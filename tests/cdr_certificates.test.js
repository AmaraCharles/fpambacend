'use strict';
// Training registry, phase 3: certificates, public verification, skills passports.
const request = require('supertest');
const { startDb, stopDb, makeUser, login } = require('./helpers/memoryDb');

let app, btmToken, verifierToken, verifier2Token, agentToken;
const A = t => ({ Authorization: `Bearer ${t}` });
const api = (method, url, token, body) => request(app)[method](`/api/cdr${url}`).set(A(token)).send(body);
const pub = url => request(app).get(`/api/public/verify${url}`);

let cohortId, t1, t2, certId, ref;

beforeAll(async () => {
  await startDb();
  app = require('../src/app');
  btmToken = (await login(app, (await makeUser({ role: 'Field Agent', division: 'Building Training & Maintenance' })).email)).body.token;
  verifierToken = (await login(app, (await makeUser({ role: 'Sub-Head', division: 'Building Training & Maintenance' })).email)).body.token;
  verifier2Token = (await login(app, (await makeUser({ role: 'Supervisor', division: 'Building Training & Maintenance' })).email)).body.token;
  agentToken = (await login(app, (await makeUser({ role: 'Field Agent', division: 'Assets & Condition' })).email)).body.token;

  const s = (await api('post', '/schools', btmToken, { name: 'Abuja Craft Academy', ownership: 'Federal', state: 'FCT', lga: 'AMAC', address: '12 Road', workshopCount: 8, condition: 'Good', traineeCapacity: 240, trainerCount: 14, trades: ['SPV-02'], contact: { headName: 'Head', phone: '0803' } })).body.school;
  await api('post', `/schools/${s._id}/submit`, btmToken);
  await api('post', `/schools/${s._id}/verify`, verifierToken, { decision: 'verified' });
  await api('post', '/competencies', btmToken, { code: 'SPV-INS-01', title: 'Install PV array', criteria: ['Mount', 'Wire'] });
  const p = (await api('post', '/programmes', btmToken, { tradeCode: 'SPV-02', name: 'Solar PV Installation — Level 2', trade: 'Solar PV Installation', level: 'Level 2' })).body.programme;
  await api('post', `/programmes/${p._id}/curriculum`, btmToken, { units: [{ title: 'Install', hours: 80 }], competencies: ['SPV-INS-01'] });
  await api('post', `/programmes/${p._id}/status`, btmToken, { status: 'published' });
  const tr = (await api('post', '/people', btmToken, { kind: 'trainer', name: 'Ibrahim Musa', state: 'FCT', licenceNumber: 'L1' })).body.person;
  await api('post', `/people/${tr._id}/verify`, verifierToken, { status: 'verified' });
  t1 = (await api('post', '/people', btmToken, { kind: 'trainee', name: 'Amina Bello', state: 'FCT', consent: true, phone: '08031111111', idNumber: '12345678901' })).body.person;
  t2 = (await api('post', '/people', btmToken, { kind: 'trainee', name: 'Daniel Okoro', state: 'FCT', consent: true })).body.person;
  cohortId = (await api('post', '/cohorts', btmToken, { name: 'Solar PV Cohort 05', programmeId: p._id, schoolId: s._id, startDate: '2026-09-01' })).body.cohort._id;
  await api('patch', `/cohorts/${cohortId}`, btmToken, { trainerIds: [tr._id], traineeIds: [t1._id, t2._id] });
  await api('post', `/cohorts/${cohortId}/sessions`, btmToken, { date: '2026-11-02', start: '09:00', end: '13:00' });
  await api('post', `/cohorts/${cohortId}/status`, btmToken, { status: 'published' });
  for (const [t, scores, outcome] of [[t1, [4, 3], 'competent'], [t2, [1, 1], 'not_yet_competent']]) {
    const r = (await api('post', '/results', btmToken, { cohortId, personId: t._id, competencyCode: 'SPV-INS-01' })).body.result;
    await api('patch', `/results/${r._id}`, btmToken, { scores, outcome });
    await api('post', `/results/${r._id}/sign`, btmToken);
  }
});
afterAll(stopDb);

describe('certificates', () => {
  it('checks eligibility and only requests certificates for eligible trainees', async () => {
    const e = await api('get', `/cohorts/${cohortId}/eligibility`, btmToken);
    const byName = Object.fromEntries(e.body.trainees.map(t => [t.name, t]));
    expect(byName['Amina Bello'].eligible).toBe(true);
    expect(byName['Daniel Okoro'].reasons[0]).toMatch(/not yet signed off Competent in SPV-INS-01/);
    expect((await api('post', '/certificates', agentToken, { cohortId, personIds: [t1._id] })).status).toBe(403);
    const r = await api('post', '/certificates', verifierToken, { cohortId, personIds: [t1._id, t2._id] });
    expect(r.status).toBe(201);
    expect(r.body.created).toBe(1);
    expect(r.body.skipped).toHaveLength(1);
    expect((await api('post', '/certificates', btmToken, { cohortId, personIds: [t1._id] })).body.skipped[0].reasons.join()).toMatch(/already waiting/);
    certId = (await api('get', '/certificates?status=requested', btmToken)).body.certificates[0]._id;
  });

  it('is approved by someone other than the requester and gets a number and check code', async () => {
    expect((await api('post', `/certificates/${certId}/decide`, btmToken, { decision: 'approved' })).status).toBe(403);        // not an approver
    expect((await api('post', `/certificates/${certId}/decide`, verifierToken, { decision: 'approved' })).status).toBe(403);   // requested it
    expect((await api('post', `/certificates/${certId}/decide`, verifier2Token, { decision: 'rejected' })).status).toBe(422);  // reason needed
    const ok = await api('post', `/certificates/${certId}/decide`, verifier2Token, { decision: 'approved' });
    expect(ok.body.certificate.status).toBe('issued');
    expect(ok.body.certificate.number).toMatch(/^BCTM-\d{2}-000001$/);
    ref = ok.body.certificate.verifyRef;
    expect(ref).toMatch(/^BCTM-\d{2}-000001-[A-Z2-9]{6}$/);
    expect(ok.body.certificate.checkCode).toBeUndefined();
    const sum = await api('get', '/summary', btmToken);
    expect(sum.body.certificates.issued).toBe(1);
  });

  it('can be checked publicly only with the check code, without personal details', async () => {
    const v = await pub(`/certificate/${ref}`);
    expect(v.status).toBe(200);
    expect(v.body.certificate).toMatchObject({ status: 'valid', holderName: 'Amina Bello', programmeName: 'Solar PV Installation — Level 2', schoolName: 'Abuja Craft Academy' });
    expect(JSON.stringify(v.body)).not.toMatch(/0803|12345678901/);
    expect((await pub(`/certificate/${ref.split('-').slice(0, 3).join('-')}`)).status).toBe(404);
    expect((await pub(`/certificate/${ref.slice(0, -1)}${ref.endsWith('A') ? 'B' : 'A'}`)).status).toBe(404);
    expect((await pub(`/certificate/${ref.toLowerCase()}`)).status).toBe(200);
  });

  it('can be revoked with a reason, and then shows as revoked', async () => {
    expect((await api('post', `/certificates/${certId}/revoke`, verifier2Token, { reason: '' })).status).toBe(422);
    expect((await api('post', `/certificates/${certId}/revoke`, verifier2Token, { reason: 'Issued against the wrong cohort' })).body.certificate.status).toBe('revoked');
    expect((await pub(`/certificate/${ref}`)).body.certificate.status).toBe('revoked');
  });
});

describe('skills passport', () => {
  let token;
  it('shows a public summary through the share link, and detail only with consent', async () => {
    const r = await api('post', `/people/${t1._id}/passport`, btmToken);
    expect(r.status).toBe(201);
    token = r.body.token;
    const p = await pub(`/passport/${token}`);
    expect(p.body.passport).toMatchObject({ name: 'Amina Bello', competenciesVerified: 1, detail: false });
    expect(p.body.passport.certificates).toHaveLength(1);
    expect(p.body.passport.competencies).toBeUndefined();
    expect(JSON.stringify(p.body)).not.toMatch(/0803|12345678901/);
    await api('patch', `/people/${t1._id}/passport`, btmToken, { detail: true });
    const d = await pub(`/passport/${token}`);
    expect(d.body.passport.competencies).toEqual([{ code: 'SPV-INS-01', title: 'Install PV array' }]);
    expect(d.body.passport.training[0]).toMatchObject({ school: 'Abuja Craft Academy', status: 'in training' });
  });

  it('a new link replaces the old one, and links can be withdrawn', async () => {
    const again = await api('post', `/people/${t1._id}/passport`, btmToken);
    expect((await pub(`/passport/${token}`)).status).toBe(404);
    expect((await pub(`/passport/${again.body.token}`)).status).toBe(200);
    expect((await api('get', `/people/${t1._id}/passport`, btmToken)).body.passport).toMatchObject({ active: true, detail: true });
    await api('post', `/people/${t1._id}/passport/revoke`, btmToken);
    expect((await pub(`/passport/${again.body.token}`)).status).toBe(404);
    expect((await api('get', `/people/${t1._id}/passport`, btmToken)).body.passport.active).toBe(false);
  });
});

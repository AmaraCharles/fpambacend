'use strict';
// Training registry, phase 2: cohorts, sessions & attendance, assessment results.
const request = require('supertest');
const { startDb, stopDb, makeUser, login } = require('./helpers/memoryDb');

let app, btmToken, verifierToken, verifier2Token, agentToken;
const A = t => ({ Authorization: `Bearer ${t}` });
const api = (method, url, token, body) => request(app)[method](`/api/cdr${url}`).set(A(token)).send(body);

let schoolId, progId, trainerId, t1, t2, cohortId, sessionId;

beforeAll(async () => {
  await startDb();
  app = require('../src/app');
  btmToken = (await login(app, (await makeUser({ role: 'Field Agent', division: 'Building Training & Maintenance' })).email)).body.token;
  verifierToken = (await login(app, (await makeUser({ role: 'Sub-Head', division: 'Building Training & Maintenance' })).email)).body.token;
  verifier2Token = (await login(app, (await makeUser({ role: 'Supervisor', division: 'Building Training & Maintenance' })).email)).body.token;
  agentToken = (await login(app, (await makeUser({ role: 'Field Agent', division: 'Assets & Condition' })).email)).body.token;

  // A verified school, a published programme with one competency, a verified trainer and two trainees.
  const s = await api('post', '/schools', btmToken, {
    name: 'Abuja Craft Academy', ownership: 'Federal', state: 'FCT', lga: 'AMAC', address: '12 Example Road', workshopCount: 8,
    condition: 'Good', traineeCapacity: 240, trainerCount: 14, trades: ['ELC-02'], contact: { headName: 'Head', phone: '08030000000' },
  });
  schoolId = s.body.school._id;
  await api('post', `/schools/${schoolId}/submit`, btmToken);
  expect((await api('post', `/schools/${schoolId}/verify`, verifierToken, { decision: 'verified' })).body.school.status).toBe('verified');
  await api('post', '/competencies', btmToken, { code: 'ELC-TST-07', title: 'Test final circuits', criteria: ['Select instruments', 'Isolate safely', 'Test in sequence', 'Record results'] });
  const p = await api('post', '/programmes', btmToken, { tradeCode: 'ELC-02', name: 'Electrical Installation L2', trade: 'Electrical Installation' });
  progId = p.body.programme._id;
  await api('post', `/programmes/${progId}/curriculum`, btmToken, { units: [{ title: 'Testing', hours: 40 }], competencies: ['ELC-TST-07'] });
  await api('post', `/programmes/${progId}/status`, btmToken, { status: 'published' });
  trainerId = (await api('post', '/people', btmToken, { kind: 'trainer', name: 'Ibrahim Musa', state: 'FCT', licenceNumber: 'LIC-1' })).body.person._id;
  t1 = (await api('post', '/people', btmToken, { kind: 'trainee', name: 'Amina Bello', state: 'FCT', consent: true })).body.person;
  t2 = (await api('post', '/people', btmToken, { kind: 'trainee', name: 'Daniel Okoro', state: 'FCT', consent: true })).body.person;
});
afterAll(stopDb);

describe('cohorts', () => {
  it('creates a cohort and only accepts verified trainers and active trainees', async () => {
    expect((await api('post', '/cohorts', agentToken, { name: 'X', programmeId: progId, schoolId })).status).toBe(403);
    const c = await api('post', '/cohorts', btmToken, { name: 'Electrical Cohort 01', programmeId: progId, schoolId, startDate: '2026-12-01', endDate: '2027-03-01' });
    expect(c.status).toBe(201);
    expect(c.body.cohort.code).toMatch(/^COH-FC-\d{4}-0001$/);
    cohortId = c.body.cohort._id;
    const bad = await api('patch', `/cohorts/${cohortId}`, btmToken, { trainerIds: [trainerId] });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatch(/not verified/);
    await api('post', `/people/${trainerId}/verify`, verifierToken, { status: 'verified' });
    expect((await api('patch', `/cohorts/${cohortId}`, btmToken, { trainerIds: [trainerId], traineeIds: [t1._id, t2._id] })).status).toBe(200);
  });

  it('lists what is missing before publishing, then snapshots the curriculum', async () => {
    const r = await api('post', `/cohorts/${cohortId}/status`, btmToken, { status: 'published' });
    expect(r.status).toBe(422);
    expect(r.body.missing).toEqual(['schedule at least one session']);
    const s = await api('post', `/cohorts/${cohortId}/sessions`, btmToken, { date: '2026-11-02', start: '09:00', end: '13:00', topic: 'Safety induction', weeks: 3 });
    expect(s.body.sessions.map(x => x.date)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16']);
    sessionId = s.body.sessions[0]._id;
    expect((await api('post', `/sessions/${sessionId}/marks`, btmToken, { marks: [] })).status).toBe(409);   // not started
    expect((await api('post', `/sessions/${sessionId}/start`, btmToken)).status).toBe(409);                  // cohort not published
    const pub = await api('post', `/cohorts/${cohortId}/status`, btmToken, { status: 'published' });
    expect(pub.body.cohort.competencies).toEqual(['ELC-TST-07']);
    expect(pub.body.cohort.curriculumVersion).toBe(1);
    expect((await api('patch', `/cohorts/${cohortId}`, btmToken, { programmeId: progId.replace(/.$/, '0') })).status).toBe(409);
  });
});

describe('attendance', () => {
  it('marks QR scans present or late, ignores re-sent offline marks, and closes with absentees', async () => {
    const future = (await api('post', `/cohorts/${cohortId}/sessions`, btmToken, { date: '2027-06-01', start: '09:00', end: '13:00' })).body.sessions[0]._id;
    expect((await api('post', `/sessions/${future}/start`, btmToken)).body.error).toMatch(/scheduled for 2027-06-01/);
    expect((await api('delete', `/sessions/${future}`, btmToken)).status).toBe(200);
    expect((await api('post', `/sessions/${sessionId}/start`, btmToken)).body.session.status).toBe('live');
    const marks = [
      { clientId: 'dev1-1', code: t1.code, method: 'qr', at: '2026-11-02T09:05:00+01:00' },
      { clientId: 'dev1-2', code: `https://example.test/passport/${t2.code}`, method: 'qr', at: '2026-11-02T09:40:00+01:00' },
      { clientId: 'dev1-3', code: 'TRN-FC-2026-9999', method: 'qr' },
    ];
    const r = await api('post', `/sessions/${sessionId}/marks`, btmToken, { marks });
    expect(r.body.results.map(x => x.status || x.error)).toEqual(['present', 'late', 'Not enrolled in this cohort']);
    const again = await api('post', `/sessions/${sessionId}/marks`, btmToken, { marks });
    expect(again.body.results.slice(0, 2).every(x => x.duplicate)).toBe(true);
    expect(again.body.attendance).toHaveLength(2);
    // A second scan of the same trainee keeps the first mark.
    const rescan = await api('post', `/sessions/${sessionId}/marks`, btmToken, { marks: [{ clientId: 'dev2-1', code: t1.code, method: 'qr', at: '2026-11-02T10:30:00+01:00' }] });
    expect(rescan.body.results[0]).toMatchObject({ already: true, status: 'present' });
    // Manual correction with an explicit status.
    const fix = await api('post', `/sessions/${sessionId}/marks`, btmToken, { marks: [{ clientId: 'm-1', personId: t2._id, method: 'manual', status: 'excused', note: 'Hospital letter' }] });
    expect(fix.body.results[0].status).toBe('excused');
  });

  it('closes a session, marks the unmarked absent, and needs a note to correct afterwards', async () => {
    const s2 = (await api('get', `/cohorts/${cohortId}`, btmToken)).body.sessions[1]._id;
    await api('post', `/sessions/${s2}/start`, btmToken);
    await api('post', `/sessions/${s2}/marks`, btmToken, { marks: [{ clientId: 'a', code: t1.code, method: 'qr', at: '2026-11-09T08:58:00+01:00' }] });
    const closed = await api('post', `/sessions/${s2}/close`, btmToken);
    expect(closed.body.markedAbsent).toBe(1);
    const noNote = await api('post', `/sessions/${s2}/marks`, btmToken, { marks: [{ clientId: 'b', personId: t2._id, method: 'manual', status: 'present' }] });
    expect(noNote.body.results[0].ok).toBe(false);
    await api('post', `/sessions/${sessionId}/close`, btmToken);
    const d = await api('get', `/cohorts/${cohortId}`, btmToken);
    const amina = d.body.trainees.find(t => t.code === t1.code);
    expect(amina.attendance).toMatchObject({ present: 2, rate: 100 });
    const daniel = d.body.trainees.find(t => t.code === t2.code);
    expect(daniel.attendance).toMatchObject({ excused: 1, absent: 1, rate: 0 });
    const sum = await api('get', '/summary', btmToken);
    expect(sum.body.cohorts.running).toBe(1);
    expect(sum.body.alerts.some(a => /below 80% attendance/.test(a.text))).toBe(true);
  });
});

describe('assessment results', () => {
  let resultId, amendmentId;
  it('scores criteria, needs every score and an outcome to sign, then locks', async () => {
    expect((await api('post', '/results', btmToken, { cohortId, personId: t1._id, competencyCode: 'ELC-XXX-01' })).status).toBe(422);
    const r = await api('post', '/results', btmToken, { cohortId, personId: t1._id, competencyCode: 'ELC-TST-07' });
    expect(r.status).toBe(201);
    expect(r.body.result.criteria).toHaveLength(4);
    resultId = r.body.result._id;
    expect((await api('post', '/results', btmToken, { cohortId, personId: t1._id, competencyCode: 'ELC-TST-07' })).body.result._id).toBe(resultId);
    expect((await api('patch', `/results/${resultId}`, btmToken, { scores: [4, 5, 4, 2] })).status).toBe(422);
    await api('patch', `/results/${resultId}`, btmToken, { scores: [4, 4, null, 2] });
    expect((await api('post', `/results/${resultId}/sign`, btmToken)).body.error).toMatch(/Score every criterion/);
    await api('patch', `/results/${resultId}`, btmToken, { scores: [4, 4, 4, 2], outcome: 'competent', notes: 'Observed on site' });
    const signed = await api('post', `/results/${resultId}/sign`, btmToken);
    expect(signed.body.result.status).toBe('signed');
    expect(signed.body.result.signedBy.name).toBeTruthy();
    expect((await api('patch', `/results/${resultId}`, btmToken, { notes: 'changed' })).status).toBe(423);
  });

  it('amendments need a reason and approval by someone other than the requester', async () => {
    expect((await api('post', `/results/${resultId}/amendments`, btmToken, { reason: 'typo', scores: [4, 4, 4, 3], outcome: 'competent' })).status).toBe(422);
    expect((await api('post', `/results/${resultId}/amendments`, btmToken, { reason: 'Criterion 4 record sheet found later', scores: [4, 4, 4, 2], outcome: 'competent' })).body.error).toMatch(/does not change/);
    const a = await api('post', `/results/${resultId}/amendments`, verifierToken, { reason: 'Criterion 4 record sheet found later', scores: [4, 4, 4, 3], outcome: 'competent' });
    expect(a.status).toBe(201);
    amendmentId = a.body.result.amendments[0]._id;
    expect((await api('post', `/results/${resultId}/amendments`, btmToken, { reason: 'Another change requested', scores: [4, 4, 4, 4], outcome: 'competent' })).status).toBe(409);
    expect((await api('get', '/amendments', btmToken)).body.amendments).toHaveLength(1);
    expect((await api('post', `/results/${resultId}/amendments/${amendmentId}/decide`, btmToken, { decision: 'approved' })).status).toBe(403);       // not a supervisor
    expect((await api('post', `/results/${resultId}/amendments/${amendmentId}/decide`, verifierToken, { decision: 'approved' })).status).toBe(403);  // own request
    const ok = await api('post', `/results/${resultId}/amendments/${amendmentId}/decide`, verifier2Token, { decision: 'approved' });
    expect(ok.body.result.criteria.map(c => c.score)).toEqual([4, 4, 4, 3]);
    expect(ok.body.result.status).toBe('signed');
  });

  it('completing the cohort marks fully competent trainees as completed', async () => {
    const r2 = await api('post', '/results', btmToken, { cohortId, personId: t2._id, competencyCode: 'ELC-TST-07' });
    await api('patch', `/results/${r2.body.result._id}`, btmToken, { scores: [1, 2, 1, 0], outcome: 'not_yet_competent' });
    await api('post', `/results/${r2.body.result._id}/sign`, btmToken);
    expect((await api('post', `/cohorts/${cohortId}/status`, btmToken, { status: 'completed' })).body.cohort.status).toBe('completed');
    const p1 = await api('get', `/people/${t1._id}`, btmToken);
    const p2 = await api('get', `/people/${t2._id}`, btmToken);
    expect([p1.body.person.status, p2.body.person.status]).toEqual(['completed', 'active']);
    const prog = await api('get', `/people/${t1._id}/progress`, btmToken);
    expect(prog.body.competencies).toEqual({ competent: 1, total: 1 });
    expect((await api('get', '/summary', btmToken)).body.completionRate).toBe(0);   // certified ÷ enrolled; no certificates issued yet
    expect((await api('patch', `/cohorts/${cohortId}`, btmToken, { name: 'x' })).status).toBe(409);
  });
});

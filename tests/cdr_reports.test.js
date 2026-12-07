'use strict';
// Training registry, phase 4: graduate follow-up, skills gaps, skills map, governed reports.
const request = require('supertest');
const { startDb, stopDb, makeUser, login } = require('./helpers/memoryDb');

let app, btmToken, verifierToken, meToken, agentToken, Certificate;
const A = t => ({ Authorization: `Bearer ${t}` });
const api = (method, url, token, body) => request(app)[method](`/api/cdr${url}`).set(A(token)).send(body);
let t1, t2, cohortId;

beforeAll(async () => {
  await startDb();
  app = require('../src/app');
  ({ Certificate } = require('../src/models/Cdr'));
  btmToken = (await login(app, (await makeUser({ role: 'Field Agent', division: 'Building Training & Maintenance' })).email)).body.token;
  verifierToken = (await login(app, (await makeUser({ role: 'Sub-Head', division: 'Building Training & Maintenance' })).email)).body.token;
  meToken = (await login(app, (await makeUser({ role: 'Sub-Head', division: 'Monitoring & Evaluation' })).email)).body.token;
  agentToken = (await login(app, (await makeUser({ role: 'Field Agent', division: 'Assets & Condition' })).email)).body.token;

  const s = (await api('post', '/schools', btmToken, { name: 'Abuja Craft Academy', ownership: 'Federal', state: 'FCT', lga: 'AMAC', address: 'x', workshopCount: 8, condition: 'Poor', traineeCapacity: 240, trainerCount: 14, trades: ['SPV-02'], contact: { headName: 'H', phone: '0803' } })).body.school;
  await api('post', `/schools/${s._id}/submit`, btmToken);
  await api('post', `/schools/${s._id}/verify`, verifierToken, { decision: 'verified' });
  await api('post', '/competencies', btmToken, { code: 'SPV-INS-01', title: 'Install PV array', criteria: ['Mount', 'Wire'] });
  const p = (await api('post', '/programmes', btmToken, { tradeCode: 'SPV-02', name: 'Solar PV Installation — Level 2', trade: 'Solar PV Installation' })).body.programme;
  await api('post', `/programmes/${p._id}/curriculum`, btmToken, { units: [{ title: 'Install', hours: 80 }], competencies: ['SPV-INS-01'] });
  await api('post', `/programmes/${p._id}/status`, btmToken, { status: 'published' });
  const tr = (await api('post', '/people', btmToken, { kind: 'trainer', name: 'Trainer', state: 'FCT', licenceNumber: 'L1' })).body.person;
  await api('post', `/people/${tr._id}/verify`, verifierToken, { status: 'verified' });
  t1 = (await api('post', '/people', btmToken, { kind: 'trainee', name: 'Amina Bello', state: 'FCT', consent: true, phone: '08031112222' })).body.person;
  t2 = (await api('post', '/people', btmToken, { kind: 'trainee', name: 'Daniel Okoro', state: 'Kano', consent: true })).body.person;
  cohortId = (await api('post', '/cohorts', btmToken, { name: 'Solar 05', programmeId: p._id, schoolId: s._id, startDate: '2026-01-10', endDate: '2026-04-30' })).body.cohort._id;
  await api('patch', `/cohorts/${cohortId}`, btmToken, { trainerIds: [tr._id], traineeIds: [t1._id, t2._id] });
  await api('post', `/cohorts/${cohortId}/sessions`, btmToken, { date: '2026-02-02', start: '09:00', end: '13:00' });
  await api('post', `/cohorts/${cohortId}/status`, btmToken, { status: 'published' });
  const r = (await api('post', '/results', btmToken, { cohortId, personId: t1._id, competencyCode: 'SPV-INS-01' })).body.result;
  await api('patch', `/results/${r._id}`, btmToken, { scores: [4, 4], outcome: 'competent' });
  await api('post', `/results/${r._id}/sign`, btmToken);
  await api('post', '/certificates', btmToken, { cohortId, personIds: [t1._id] });
  const cert = (await api('get', '/certificates?status=requested', btmToken)).body.certificates[0];
  await api('post', `/certificates/${cert._id}/decide`, verifierToken, { decision: 'approved' });
  await Certificate.updateOne({ _id: cert._id }, { issuedAt: new Date('2026-05-02') });   // certified 7 months ago → due
});
afterAll(stopDb);

describe('graduate follow-up and outcomes', () => {
  it('lists graduates due a 6-month follow-up, with phone numbers only for registry managers', async () => {
    const due = await api('get', '/followups/due', btmToken);
    expect(due.body.graduates).toHaveLength(1);
    expect(due.body.graduates[0]).toMatchObject({ name: 'Amina Bello', due: true, phone: '08031112222' });
    const other = await api('get', '/followups/due', agentToken);
    expect(other.body.graduates[0].phone).toBeUndefined();
  });

  it('records follow-ups and computes outcome KPIs', async () => {
    expect((await api('post', '/followups', agentToken, { personId: t1._id, channel: 'sms', status: 'employed' })).status).toBe(403);
    expect((await api('post', '/followups', btmToken, { personId: t2._id, channel: 'sms', status: 'employed' })).status).toBe(422);   // no certificate
    const f = await api('post', '/followups', btmToken, { personId: t1._id, round: '6m', channel: 'call_centre', status: 'employed', inTrade: true, monthlyIncome: 150000, employer: 'SunWorks Ltd' });
    expect(f.status).toBe(201);
    const o = await api('get', '/outcomes', btmToken);
    const k = Object.fromEntries(o.body.kpis.map(x => [x.key, x.value]));
    expect(k).toMatchObject({ employed_6m: 100, self_employed_6m: 0, median_income: 150000, in_trade: 100, response_rate: 100 });
    expect(o.body.kpis[0]).toMatchObject({ owner: 'M&E Directorate', version: '1.0' });
    expect(o.body.funnel.find(z => z.zone === 'North Central')).toMatchObject({ enrolled: 1, certified: 1 });
    expect(o.body.funnel.find(z => z.zone === 'North West')).toMatchObject({ enrolled: 1, certified: 0 });
    expect((await api('get', '/followups/due', btmToken)).body.graduates).toHaveLength(0);
    expect((await api('get', '/followups', agentToken)).body.followUps[0].employer).toBeUndefined();
  });
});

describe('skills gaps and map', () => {
  it('ranks gaps as demand minus certified and in-training supply', async () => {
    await api('post', '/demand', btmToken, { tradeCode: 'SPV-02', state: 'FCT', workersNeeded: 10, level: 'High', source: 'Employer survey Q1 2026' });
    await api('post', '/demand', btmToken, { trade: 'HVAC maintenance', state: 'National', workersNeeded: 40, source: 'Project pipeline' });
    expect((await api('post', '/demand', btmToken, { trade: '', workersNeeded: 5 })).status).toBe(422);
    const g = (await api('get', '/gaps', btmToken)).body.gaps;
    expect(g[0]).toMatchObject({ trade: 'HVAC maintenance', gap: 40, level: 'High' });
    expect(g[1]).toMatchObject({ trade: 'Solar PV Installation', state: 'FCT', workersNeeded: 10, certified: 1, inTraining: 2, gap: 7, intensity: 0.7, level: 'High' });
  });

  it('builds map layers per state', async () => {
    const m = (await api('get', '/map', agentToken)).body;
    const fct = m.states.find(s => s.state === 'FCT');
    expect(fct).toMatchObject({ schools: 1, trainees: 2, skilled: 1, trades: ['SPV-02'], gapIntensity: 0.7 });
    expect(fct.condition.Poor).toBe(1);
    expect(m.schools[0]).toMatchObject({ name: 'Abuja Craft Academy', approximate: true });
    expect(m.nationalGaps[0].trade).toBe('HVAC maintenance');
  });
});

describe('governed reports', () => {
  it('generates every report type', async () => {
    const cat = (await api('get', '/reports/catalogue', btmToken)).body;
    expect(cat.reports).toHaveLength(7);
    expect(cat.definitions.find(d => d.key === 'completion_rate').definition).toMatch(/Certified trainees ÷ eligible enrolments/);
    for (const r of cat.reports) {
      const g = await api('post', '/reports', btmToken, { reportKey: r.key, from: '2026-01-01', to: '2026-12-31', label: '2026' });
      expect(g.status).toBe(201);
      expect(g.body.report.data.kpis.length).toBeGreaterThan(0);
    }
    const fac = (await api('get', '/reports?reportKey=facility-condition', btmToken)).body.reports[0];
    const full = (await api('get', `/reports/${fac._id}`, btmToken)).body.report;
    expect(full.data.tables[1].rows[0]).toContain('Abuja Craft Academy');
  });

  it('moves draft → review → approved, with approval by someone else', async () => {
    const r = (await api('post', '/reports', verifierToken, { reportKey: 'national-performance', from: '2026-01-01', to: '2026-03-31', label: 'Q1 2026' })).body.report;
    expect((await api('post', `/reports/${r._id}/decide`, meToken, { decision: 'approved' })).status).toBe(409);   // still a draft
    expect((await api('post', `/reports/${r._id}/submit`, verifierToken)).body.report.status).toBe('review');
    expect((await api('post', `/reports/${r._id}/decide`, btmToken, { decision: 'approved' })).status).toBe(403);      // not an approver
    expect((await api('post', `/reports/${r._id}/decide`, verifierToken, { decision: 'approved' })).status).toBe(403); // generated it
    expect((await api('post', `/reports/${r._id}/decide`, meToken, { decision: 'returned' })).status).toBe(422);       // needs a note
    const ok = await api('post', `/reports/${r._id}/decide`, meToken, { decision: 'approved' });
    expect(ok.body.report.status).toBe('approved');
    expect(ok.body.report.approvedBy.name).toBeTruthy();
    expect((await api('delete', `/reports/${r._id}`, btmToken)).status).toBe(409);
    const kp = Object.fromEntries(ok.body.report.data.kpis.map(k => [k.key, k.value]));
    expect(kp.enrolments).toBe(2);
  });
});

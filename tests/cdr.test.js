'use strict';
// Building Training & Maintenance Capacity Development Registry, phase 1.
const request = require('supertest');
const { startDb, stopDb, makeUser, login, eventually } = require('./helpers/memoryDb');

let app, admin, adminToken, btmToken, btmUser, verifierToken, agentToken, mdaToken;
const A = t => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  await startDb();
  app = require('../src/app');
  admin = await makeUser({ role: 'System Admin', division: 'All' });
  adminToken = (await login(app, admin.email)).body.token;
  btmUser = await makeUser({ role: 'Field Agent', division: 'Building Training & Maintenance' });
  btmToken = (await login(app, btmUser.email)).body.token;
  const verifier = await makeUser({ role: 'Sub-Head', division: 'Building Training & Maintenance' });
  verifierToken = (await login(app, verifier.email)).body.token;
  const agent = await makeUser({ role: 'Field Agent', division: 'Assets & Condition' });
  agentToken = (await login(app, agent.email)).body.token;
  const mda = await makeUser({ role: 'MDA Agent', division: null, mda: 'FMHUD' });
  mdaToken = (await login(app, mda.email)).body.token;
});
afterAll(stopDb);

const FULL = {
  name: 'Abuja Craft Academy', ownership: 'Federal', state: 'FCT', lga: 'AMAC', address: '12 Example Road, Garki',
  workshopCount: 8, condition: 'Good', traineeCapacity: 240, trainerCount: 14, trades: ['ELC-01'],
  contact: { headName: 'Head Teacher', phone: '08030000000' },
};

describe('programmes and competencies', () => {
  let progId;
  it('adds starter trades and enforces trade-code rules', async () => {
    expect((await request(app).post('/api/cdr/programmes/starters').set(A(agentToken))).status).toBe(403);
    expect((await request(app).post('/api/cdr/programmes/starters').set(A(btmToken))).body.added).toBe(6);
    expect((await request(app).post('/api/cdr/programmes/starters').set(A(btmToken))).body.added).toBe(0);
    expect((await request(app).post('/api/cdr/programmes').set(A(btmToken)).send({ tradeCode: 'bad', name: 'X', trade: 'Y' })).status).toBe(422);
    const p = await request(app).post('/api/cdr/programmes').set(A(btmToken)).send({ tradeCode: 'elc-02', name: 'Electrical Installation', trade: 'Electrical Installation', level: 'Level 2' });
    expect(p.status).toBe(201);
    expect(p.body.programme.tradeCode).toBe('ELC-02');
    progId = p.body.programme._id;
    expect((await request(app).post('/api/cdr/programmes').set(A(btmToken)).send({ tradeCode: 'ELC-02', name: 'Dup', trade: 'Dup' })).status).toBe(409);
    expect((await request(app).patch(`/api/cdr/programmes/${progId}`).set(A(btmToken)).send({ tradeCode: 'ELC-03' })).status).toBe(422);
  });

  it('versions curricula, checks competency codes, and needs a curriculum to publish', async () => {
    expect((await request(app).post(`/api/cdr/programmes/${progId}/status`).set(A(btmToken)).send({ status: 'published' })).status).toBe(422);
    const c = await request(app).post('/api/cdr/competencies').set(A(btmToken)).send({ code: 'elc-tst-07', title: 'Test final circuits', tradeCode: 'ELC-02', criteria: 'Select instrument\nIsolate\nTest and record' });
    expect(c.status).toBe(201);
    expect(c.body.competency.criteria).toHaveLength(3);
    expect((await request(app).patch(`/api/cdr/competencies/${c.body.competency._id}`).set(A(btmToken)).send({ code: 'ELC-TST-08' })).status).toBe(422);
    expect((await request(app).post(`/api/cdr/programmes/${progId}/curriculum`).set(A(btmToken)).send({ units: [{ title: 'Safety' }], competencies: ['NOPE-XX-01'] })).status).toBe(422);
    const v1 = await request(app).post(`/api/cdr/programmes/${progId}/curriculum`).set(A(btmToken)).send({ units: [{ title: 'Safety induction', hours: 40 }, { title: 'Wiring systems', hours: 200 }], competencies: ['ELC-TST-07'] });
    expect(v1.body.programme.curriculum).toHaveLength(1);
    expect(v1.body.programme.totalHours).toBe(240);
    const v2 = await request(app).post(`/api/cdr/programmes/${progId}/curriculum`).set(A(btmToken)).send({ units: [{ title: 'Safety induction', hours: 60 }], competencies: [] });
    expect(v2.body.programme.curriculum.map(v => v.version)).toEqual([1, 2]);
    expect(v2.body.programme.curriculum[0].units[0].hours).toBe(40);        // earlier version unchanged
    expect((await request(app).post(`/api/cdr/programmes/${progId}/status`).set(A(btmToken)).send({ status: 'published' })).body.programme.status).toBe('published');
  });
});

describe('school portal (no sign-in)', () => {
  let token;
  it('starts, saves and refuses to submit an incomplete application', async () => {
    const meta = await request(app).get('/api/public/schools/meta');
    expect(meta.body.trades.map(t => t.code)).toEqual(['ELC-02']);          // only published programmes
    const start = await request(app).post('/api/public/schools/applications').send({ name: 'Kano Technical Centre' });
    expect(start.status).toBe(201);
    token = start.body.token;
    expect((await request(app).get('/api/public/schools/applications/not-a-real-token-xxxxxxxxxxxxxxxxxx')).status).toBe(404);
    const sub = await request(app).post(`/api/public/schools/applications/${token}/submit`).send({ declarationName: 'Musa Bello' });
    expect(sub.status).toBe(422);
    expect(sub.body.missing).toContain('trainee capacity');
  });

  it('cannot set status or code through the form, and submits once complete', async () => {
    const saved = await request(app).put(`/api/public/schools/applications/${token}`).send({ ...FULL, name: 'Kano Technical Centre', state: 'Kano', status: 'verified', code: 'HACK-1' });
    expect(saved.body.application.status).toBe('draft');
    expect(saved.body.application.code).toBeNull();
    expect(saved.body.application.missing).toEqual([]);
    const up = await request(app).post(`/api/public/schools/applications/${token}/documents`).field('kind', 'site_plan').attach('file', Buffer.from('%PDF-1.4 test'), { filename: 'plan.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(201);
    expect(up.body.application.documents[0]).toMatchObject({ name: 'plan.pdf', kind: 'site_plan' });
    expect((await request(app).post(`/api/public/schools/applications/${token}/submit`).send({})).status).toBe(422);   // needs declaration
    const done = await request(app).post(`/api/public/schools/applications/${token}/submit`).send({ declarationName: 'Musa Bello' });
    expect(done.status).toBe(200);
    expect(done.body.application.status).toBe('pending');
    expect(done.body.application.code).toMatch(/^SCH-KN-\d{4}-0001$/);
    expect((await request(app).put(`/api/public/schools/applications/${token}`).send({ name: 'Changed' })).status).toBe(409);
    const Notification = require('../src/models/Notification');
    expect(await eventually(() => Notification.findOne({ user: btmUser._id, type: 'CDR_SCHOOL_SUBMITTED' }))).toBeTruthy();
  });

  it('is verified by a division Sub-Head, not by regular staff', async () => {
    const list = await request(app).get('/api/cdr/schools?status=pending').set(A(agentToken));
    expect(list.status).toBe(200);
    const id = list.body.schools[0]._id;
    expect((await request(app).post(`/api/cdr/schools/${id}/verify`).set(A(btmToken)).send({ decision: 'verified' })).status).toBe(403);
    expect((await request(app).post(`/api/cdr/schools/${id}/verify`).set(A(verifierToken)).send({ decision: 'rejected' })).status).toBe(422);
    const ok = await request(app).post(`/api/cdr/schools/${id}/verify`).set(A(verifierToken)).send({ decision: 'verified', note: 'Site visit done' });
    expect(ok.body.school.status).toBe('verified');
    const seen = await request(app).get(`/api/public/schools/applications/${token}`);
    expect(seen.body.application).toMatchObject({ status: 'verified', decisionNote: 'Site visit done' });
  });
});

describe('staff-registered schools', () => {
  it('cannot be verified by the person who registered them; MDA accounts are kept out', async () => {
    expect((await request(app).get('/api/cdr/schools').set(A(mdaToken))).status).toBe(403);
    const created = await request(app).post('/api/cdr/schools').set(A(adminToken)).send(FULL);
    const id = created.body.school._id;
    expect(created.body.school.status).toBe('draft');
    const sub = await request(app).post(`/api/cdr/schools/${id}/submit`).set(A(adminToken));
    expect(sub.body.school.code).toMatch(/^SCH-FC-\d{4}-0001$/);
    expect((await request(app).post(`/api/cdr/schools/${id}/verify`).set(A(adminToken)).send({ decision: 'verified' })).status).toBe(403);
    expect((await request(app).post(`/api/cdr/schools/${id}/verify`).set(A(verifierToken)).send({ decision: 'verified' })).status).toBe(200);
  });
});

describe('people', () => {
  let schoolId, trainerId;
  beforeAll(async () => {
    schoolId = (await request(app).get('/api/cdr/schools?status=verified').set(A(adminToken))).body.schools[0]._id;
  });

  it('needs consent for trainees and gives registry codes', async () => {
    expect((await request(app).post('/api/cdr/people').set(A(btmToken)).send({ kind: 'trainee', name: 'Ada Trainee', state: 'FCT' })).status).toBe(422);
    const t = await request(app).post('/api/cdr/people').set(A(btmToken)).send({ kind: 'trainee', name: 'Ada Trainee', state: 'FCT', schoolId, consent: true, phone: '0801', idNumber: '12345678901' });
    expect(t.status).toBe(201);
    expect(t.body.person.code).toMatch(/^TRN-FC-\d{4}-0001$/);
    expect(t.body.person.consent.given).toBe(true);
    // Staff outside the division can see the record but not contact or ID details.
    const seen = await request(app).get(`/api/cdr/people/${t.body.person._id}`).set(A(agentToken));
    expect(seen.body.person.name).toBe('Ada Trainee');
    expect(seen.body.person.phone).toBeUndefined();
    expect(seen.body.person.idNumber).toBeUndefined();
  });

  it('verifies trainers only with a licence, and not by whoever registered them', async () => {
    const tr = await request(app).post('/api/cdr/people').set(A(btmToken)).send({ kind: 'trainer', name: 'Ibrahim Trainer', state: 'FCT', schoolId, trades: ['ELC-02'] });
    trainerId = tr.body.person._id;
    expect(tr.body.person.status).toBe('pending');
    expect((await request(app).post(`/api/cdr/people/${trainerId}/verify`).set(A(verifierToken)).send({ status: 'verified' })).status).toBe(422);
    await request(app).patch(`/api/cdr/people/${trainerId}`).set(A(btmToken)).send({ licenceNumber: 'LIC-001', licenceExpiry: new Date(Date.now() + 10 * 86400000).toISOString() });
    expect((await request(app).post(`/api/cdr/people/${trainerId}/verify`).set(A(verifierToken)).send({ status: 'verified' })).body.person.status).toBe('verified');
  });

  it('summarises the registry by zone with alerts', async () => {
    const s = (await request(app).get('/api/cdr/summary').set(A(agentToken))).body;
    expect(s.schools.verified).toBe(2);
    expect(s.trainees.active).toBe(1);
    expect(s.trainers.expiringSoon).toBe(1);
    expect(s.zones.find(z => z.zone === 'North Central')).toMatchObject({ schools: 1, trainees: 1 });
    expect(s.zones.find(z => z.zone === 'North West').schools).toBe(1);
    expect(s.alerts.some(a => /licence/.test(a.text))).toBe(true);
    expect(s.canManage).toBe(false);
  });
});

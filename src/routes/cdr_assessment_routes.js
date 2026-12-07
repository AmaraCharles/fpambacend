'use strict';
// ── TRAINING REGISTRY, PHASE 2: cohorts, attendance and assessment ───────────
// Mounted at /api/cdr next to cdr_routes.js (same access rules).
//
// Cohorts:   GET / POST /cohorts · GET / PATCH /cohorts/:id · POST /cohorts/:id/status { status, note }
//            GET /cohorts/:id/assessment (candidates × competencies with results)
// Sessions:  POST /cohorts/:id/sessions { date, start, end, topic, lateAfter, weeks }
//            GET / PATCH / DELETE /sessions/:id · POST /sessions/:id/start · POST /sessions/:id/close
//            POST /sessions/:id/marks { marks: [{ clientId, code | personId, status?, method, at, note }] }
//              (idempotent by clientId, so an offline device can re-send its queue safely)
// Results:   POST /results { cohortId, personId, competencyCode } · PATCH /results/:id { scores, outcome, notes }
//            POST /results/:id/sign · POST|GET|DELETE /results/:id/evidence[/:fileId]
//            POST /results/:id/amendments { reason, scores, outcome, notes }
//            POST /results/:id/amendments/:aid/decide { decision: approved|rejected, note }
//            GET /amendments?status=pending
// Progress:  GET /people/:id/progress
//
// Rules from the spec: results are locked once the assessor signs them off; a
// change after that needs a written reason and a supervisor's approval, and the
// person who asked for the change cannot approve it.

const router = require('express').Router();
const { Cohort, Session, Result, Programme, School, Person, Competency, COHORT_STATUSES, ATTENDANCE_STATUSES } = require('../models/Cdr');
const { registryId } = require('../utils/cdr');
const { auditLog } = require('../middleware/auditMiddleware');
const { evidenceUploader } = require('../middleware/upload');
const { scanUploads } = require('../middleware/fileScan');
const photoSvc = require('../services/photoService');
const { cohortAttendance, personAttendance, competentSets } = require('../services/cdrProgress');
const { canManage, canVerify, view, edit, requireVerify, wrap, str, who, byId } = require('./cdr_routes');

const DAY = 86400000;
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T00:00:00Z'));
const isTime = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const toDate = v => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d : null; };
// Session times are Nigerian time (WAT, UTC+1, no daylight saving).
const startOf = s => new Date(`${s.date}T${s.start}:00+01:00`);
const fail = (res, code, error, extra) => res.status(code).json({ error, ...extra });
const ids = a => (Array.isArray(a) ? a : []).map(String).filter(x => /^[a-f0-9]{24}$/i.test(x));
const LOCKED = ['completed', 'cancelled'];

// ── Cohorts ──────────────────────────────────────────────────────────────────
async function cohortRows(cohorts) {
  const [programmes, schools, att] = await Promise.all([
    Programme.find({ _id: { $in: cohorts.map(c => c.programmeId) } }, { name: 1, tradeCode: 1 }).lean(),
    School.find({ _id: { $in: cohorts.map(c => c.schoolId) } }, { name: 1, code: 1 }).lean(),
    cohortAttendance(cohorts.map(c => c._id)),
  ]);
  const pn = Object.fromEntries(programmes.map(p => [String(p._id), p.name]));
  const sn = Object.fromEntries(schools.map(s => [String(s._id), s.name]));
  return cohorts.map(c => ({
    _id: c._id, code: c.code, name: c.name, status: c.status, tradeCode: c.tradeCode, state: c.state,
    programmeName: pn[String(c.programmeId)] || '', schoolName: sn[String(c.schoolId)] || '',
    trainees: c.traineeIds.length, trainers: c.trainerIds.length, startDate: c.startDate, endDate: c.endDate,
    attendanceRate: att[String(c._id)]?.rate ?? null, sessionsHeld: att[String(c._id)]?.sessions || 0,
  }));
}

router.get('/cohorts', ...view, wrap(async (req, res) => {
  const q = {};
  if (COHORT_STATUSES.includes(req.query.status)) q.status = req.query.status;
  if (req.query.schoolId) q.schoolId = req.query.schoolId;
  if (req.query.personId) q.$or = [{ traineeIds: req.query.personId }, { trainerIds: req.query.personId }];
  const cohorts = await Cohort.find(q).sort({ startDate: -1, createdAt: -1 }).limit(500).lean();
  const pending = await Result.countDocuments({ 'amendments.status': 'pending' });
  res.json({ cohorts: await cohortRows(cohorts), pendingAmendments: pending, canManage: canManage(req.user), canVerify: canVerify(req.user) });
}));

// The competencies a cohort is assessed on: its snapshot once published,
// otherwise the programme's current curriculum.
async function cohortCompetencyCodes(c, programme) {
  if (c.status !== 'planning') return c.competencies;
  const p = programme || await Programme.findById(c.programmeId, { curriculum: 1 }).lean();
  return p?.curriculum?.at(-1)?.competencies || [];
}

router.get('/cohorts/:id', ...view, wrap(async (req, res) => {
  const c = await Cohort.findById(req.params.id).lean().catch(() => null);
  if (!c) return fail(res, 404, 'Cohort not found');
  const [programme, school, people, sessions, att, sets] = await Promise.all([
    Programme.findById(c.programmeId, { name: 1, tradeCode: 1, status: 1, level: 1, curriculum: 1 }).lean(),
    School.findById(c.schoolId, { name: 1, code: 1, status: 1, state: 1 }).lean(),
    Person.find({ _id: { $in: [...c.trainerIds, ...c.traineeIds] } }, { name: 1, code: 1, kind: 1, status: 1 }).lean(),
    Session.find({ cohortId: c._id }, { attendance: 0 }).sort({ date: 1, start: 1 }).lean(),
    personAttendance(c.traineeIds, c._id),
    competentSets(c._id),
  ]);
  const counts = await Session.aggregate([{ $match: { cohortId: c._id } }, { $unwind: '$attendance' }, { $group: { _id: { s: '$_id', st: '$attendance.status' }, n: { $sum: 1 } } }]);
  const sc = {};
  for (const r of counts) (sc[String(r._id.s)] ||= {})[r._id.st] = r.n;
  const codes = await cohortCompetencyCodes(c, programme);
  const comps = await Competency.find({ code: { $in: codes } }, { code: 1, title: 1 }).lean();
  const pmap = Object.fromEntries(people.map(p => [String(p._id), p]));
  res.json({
    cohort: c,
    programme: programme && { _id: programme._id, name: programme.name, tradeCode: programme.tradeCode, status: programme.status, level: programme.level, curriculumVersion: programme.curriculum?.at(-1)?.version || null },
    school,
    competencies: codes.map(code => ({ code, title: comps.find(x => x.code === code)?.title || '' })),
    trainers: c.trainerIds.map(id => pmap[String(id)]).filter(Boolean),
    trainees: c.traineeIds.map(id => pmap[String(id)]).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)).map(p => ({
      ...p, attendance: att[String(p._id)] || null, competent: sets[String(p._id)]?.size || 0,
    })),
    sessions: sessions.map(s => ({ ...s, counts: sc[String(s._id)] || {} })),
    canManage: canManage(req.user), canVerify: canVerify(req.user),
  });
}));

router.post('/cohorts', ...edit, auditLog('CDR_COHORT_CREATED', 'CdrCohort'), wrap(async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 160);
  if (!name) return fail(res, 422, 'Give the cohort a name');
  const [p, s] = await Promise.all([byId(Programme, b.programmeId), byId(School, b.schoolId)]);
  if (!p || p.status === 'retired') return fail(res, 422, 'Choose a current programme');
  if (!s || !['verified', 'pending'].includes(s.status)) return fail(res, 422, 'Choose a registered school');
  const c = await Cohort.create({
    code: await registryId('COH', s.state), name, programmeId: p._id, tradeCode: p.tradeCode, schoolId: s._id, state: s.state,
    startDate: toDate(b.startDate), endDate: toDate(b.endDate), createdBy: req.user._id,
    history: [{ status: 'planning', by: who(req), note: 'Cohort created' }],
  });
  res.locals.auditEntityId = c.code;
  res.status(201).json({ cohort: c });
}));

router.patch('/cohorts/:id', ...edit, auditLog('CDR_COHORT_UPDATED', 'CdrCohort'), wrap(async (req, res) => {
  const c = await byId(Cohort, req.params.id);
  if (!c) return fail(res, 404, 'Cohort not found');
  if (LOCKED.includes(c.status)) return fail(res, 409, `This cohort is ${c.status} and can no longer change`);
  const b = req.body || {};
  if (b.name !== undefined) { const n = str(b.name, 160); if (!n) return fail(res, 422, 'Name is required'); c.name = n; }
  if (b.startDate !== undefined) c.startDate = toDate(b.startDate);
  if (b.endDate !== undefined) c.endDate = toDate(b.endDate);
  if (c.startDate && c.endDate && c.endDate < c.startDate) return fail(res, 422, 'The end date is before the start date');
  if (b.programmeId !== undefined && String(b.programmeId) !== String(c.programmeId)) {
    if (c.status !== 'planning') return fail(res, 409, 'The programme is fixed once the cohort is published');
    const p = await byId(Programme, b.programmeId);
    if (!p || p.status === 'retired') return fail(res, 422, 'Choose a current programme');
    c.programmeId = p._id; c.tradeCode = p.tradeCode;
  }
  if (b.trainerIds !== undefined) {
    const want = ids(b.trainerIds);
    const found = await Person.find({ _id: { $in: want }, kind: 'trainer' }, { name: 1, status: 1 }).lean();
    if (found.length !== want.length) return fail(res, 422, 'Choose trainers from the registry');
    const unverified = found.filter(p => p.status !== 'verified').map(p => p.name);
    if (unverified.length) return fail(res, 422, `Only verified trainers can be assigned: ${unverified.join(', ')} ${unverified.length === 1 ? 'is' : 'are'} not verified`);
    c.trainerIds = want;
  }
  if (b.traineeIds !== undefined) {
    const want = [...new Set(ids(b.traineeIds))];
    if (want.length > 500) return fail(res, 422, 'A cohort can hold at most 500 trainees');
    const found = await Person.find({ _id: { $in: want }, kind: 'trainee' }, { name: 1, status: 1 }).lean();
    if (found.length !== want.length) return fail(res, 422, 'Choose trainees from the registry');
    const added = new Set(want.filter(id => !c.traineeIds.map(String).includes(id)));
    const inactive = found.filter(p => added.has(String(p._id)) && p.status !== 'active').map(p => p.name);
    if (inactive.length) return fail(res, 422, `Only active trainees can be enrolled: ${inactive.join(', ')}`);
    const removed = c.traineeIds.map(String).filter(id => !want.includes(id));
    if (removed.length && await Result.exists({ cohortId: c._id, personId: { $in: removed } })) {
      return fail(res, 409, 'A trainee you removed already has assessment results in this cohort, so they must stay enrolled');
    }
    c.traineeIds = want;
  }
  await c.save();
  res.locals.auditEntityId = c.code;
  res.json({ cohort: c });
}));

router.post('/cohorts/:id/status', ...edit, auditLog('CDR_COHORT_STATUS', 'CdrCohort'), wrap(async (req, res) => {
  const c = await byId(Cohort, req.params.id);
  if (!c) return fail(res, 404, 'Cohort not found');
  const status = req.body?.status, note = str(req.body?.note, 500);
  if (status === 'published') {
    if (c.status !== 'planning') return fail(res, 409, 'Only a cohort in planning can be published');
    const [p, s, sessions] = await Promise.all([Programme.findById(c.programmeId).lean(), School.findById(c.schoolId, { status: 1 }).lean(), Session.countDocuments({ cohortId: c._id })]);
    const missing = [];
    if (p?.status !== 'published') missing.push('the programme must be published');
    if (!p?.curriculum?.at(-1)?.competencies?.length) missing.push('the programme curriculum needs at least one competency');
    if (s?.status !== 'verified') missing.push('the school must be verified');
    if (!c.trainerIds.length) missing.push('assign a trainer');
    if (!c.traineeIds.length) missing.push('enrol trainees');
    if (!sessions) missing.push('schedule at least one session');
    if (missing.length) return fail(res, 422, `Before publishing: ${missing.join('; ')}`, { missing });
    const cur = p.curriculum.at(-1);
    c.curriculumVersion = cur.version;
    c.competencies = cur.competencies;
  } else if (status === 'completed') {
    if (c.status !== 'published') return fail(res, 409, 'Only a published cohort can be completed');
    if (await Session.exists({ cohortId: c._id, status: 'live' })) return fail(res, 409, 'Close the live session first');
  } else if (status === 'cancelled') {
    if (LOCKED.includes(c.status)) return fail(res, 409, `This cohort is already ${c.status}`);
    if (!note) return fail(res, 422, 'Give a reason for cancelling');
  } else return fail(res, 422, 'Status must be published, completed or cancelled');
  c.status = status;
  c.history.push({ status, by: who(req), note });
  await c.save();
  // Trainees competent in every competency of the cohort are marked as having completed training.
  if (status === 'completed' && c.competencies.length) {
    const sets = await competentSets(c._id);
    const done = c.traineeIds.filter(t => c.competencies.every(code => sets[String(t)]?.has(code)));
    if (done.length) await Person.updateMany({ _id: { $in: done }, status: 'active' }, { $set: { status: 'completed' }, $push: { history: { status: 'completed', by: who(req), note: `Completed ${c.code}`, at: new Date() } } });
  }
  res.locals.auditEntityId = c.code;
  res.json({ cohort: c });
}));

// ── Sessions & attendance ────────────────────────────────────────────────────
function sessionFields(b, s = {}) {
  const out = {};
  if (b.date !== undefined) { if (!isDate(b.date)) throw Object.assign(new Error('Date must be YYYY-MM-DD'), { name: 'ValidationError' }); out.date = b.date; }
  for (const k of ['start', 'end']) if (b[k] !== undefined) { if (!isTime(b[k])) throw Object.assign(new Error('Times must be HH:MM'), { name: 'ValidationError' }); out[k] = b[k]; }
  if ((out.end || s.end) && (out.start || s.start) && (out.end || s.end) <= (out.start || s.start)) throw Object.assign(new Error('The session must end after it starts'), { name: 'ValidationError' });
  if (b.topic !== undefined) out.topic = str(b.topic, 160);
  if (b.lateAfter !== undefined) out.lateAfter = Math.max(0, Math.min(240, Number(b.lateAfter) || 0));
  return out;
}

router.post('/cohorts/:id/sessions', ...edit, auditLog('CDR_SESSION_SCHEDULED', 'CdrCohort'), wrap(async (req, res) => {
  const c = await byId(Cohort, req.params.id);
  if (!c) return fail(res, 404, 'Cohort not found');
  if (LOCKED.includes(c.status)) return fail(res, 409, `This cohort is ${c.status}`);
  const f = sessionFields(req.body || {});
  if (!f.date) return fail(res, 422, 'Choose a date');
  const weeks = Math.max(1, Math.min(52, Number(req.body?.weeks) || 1));
  const docs = Array.from({ length: weeks }, (_, i) => ({ ...f, cohortId: c._id, date: new Date(new Date(f.date + 'T00:00:00Z').getTime() + i * 7 * DAY).toISOString().slice(0, 10) }));
  const created = await Session.insertMany(docs);
  res.locals.auditEntityId = c.code;
  res.status(201).json({ sessions: created });
}));

async function sessionWithCohort(id) {
  const s = await byId(Session, id);
  if (!s) return {};
  return { s, c: await Cohort.findById(s.cohortId) };
}

router.get('/sessions/:id', ...view, wrap(async (req, res) => {
  const s = await Session.findById(req.params.id).lean().catch(() => null);
  if (!s) return fail(res, 404, 'Session not found');
  const c = await Cohort.findById(s.cohortId, { code: 1, name: 1, status: 1, traineeIds: 1, tradeCode: 1 }).lean();
  const roster = await Person.find({ _id: { $in: c?.traineeIds || [] } }, { name: 1, code: 1 }).sort({ name: 1 }).lean();
  res.json({ session: s, cohort: c && { _id: c._id, code: c.code, name: c.name, status: c.status, tradeCode: c.tradeCode }, roster, canManage: canManage(req.user) });
}));

router.patch('/sessions/:id', ...edit, wrap(async (req, res) => {
  const { s, c } = await sessionWithCohort(req.params.id);
  if (!s) return fail(res, 404, 'Session not found');
  if (s.status !== 'scheduled' || LOCKED.includes(c?.status)) return fail(res, 409, 'Only a scheduled session can be changed');
  s.set(sessionFields(req.body || {}, s));
  await s.save();
  res.json({ session: s });
}));

router.delete('/sessions/:id', ...edit, auditLog('CDR_SESSION_REMOVED', 'CdrSession'), wrap(async (req, res) => {
  const s = await byId(Session, req.params.id);
  if (!s) return fail(res, 404, 'Session not found');
  if (s.status !== 'scheduled' || s.attendance.length) return fail(res, 409, 'Only a session that has not started can be removed');
  await s.deleteOne();
  res.json({ ok: true });
}));

router.post('/sessions/:id/start', ...edit, auditLog('CDR_SESSION_STARTED', 'CdrSession'), wrap(async (req, res) => {
  const { s, c } = await sessionWithCohort(req.params.id);
  if (!s) return fail(res, 404, 'Session not found');
  if (c?.status !== 'published') return fail(res, 409, 'Publish the cohort before taking attendance');
  if (s.status === 'closed') return fail(res, 409, 'This session is already closed');
  if (s.status === 'scheduled' && startOf(s).getTime() - Date.now() > DAY) return fail(res, 409, `This session is scheduled for ${s.date}`);
  if (s.status === 'scheduled') { s.status = 'live'; s.openedAt = new Date(); await s.save(); }
  res.json({ session: s });
}));

router.post('/sessions/:id/close', ...edit, auditLog('CDR_SESSION_CLOSED', 'CdrSession'), wrap(async (req, res) => {
  const { s, c } = await sessionWithCohort(req.params.id);
  if (!s) return fail(res, 404, 'Session not found');
  if (s.status !== 'live') return fail(res, 409, 'Only a live session can be closed');
  const marked = new Set(s.attendance.map(m => String(m.personId)));
  const people = await Person.find({ _id: { $in: c.traineeIds.filter(t => !marked.has(String(t))) } }, { code: 1 }).lean();
  const now = new Date();
  for (const p of people) s.attendance.push({ personId: p._id, code: p.code, status: 'absent', method: 'auto', at: now, by: who(req) });
  s.status = 'closed'; s.closedAt = now;
  await s.save();
  res.json({ session: s, markedAbsent: people.length });
}));

// Attendance marks from the live session screen. Each mark carries a clientId
// so a device that was offline can re-send its whole queue without duplicates.
router.post('/sessions/:id/marks', ...edit, wrap(async (req, res) => {
  const { s, c } = await sessionWithCohort(req.params.id);
  if (!s) return fail(res, 404, 'Session not found');
  if (s.status === 'scheduled') return fail(res, 409, 'Start the session first');
  if (c?.status !== 'published') return fail(res, 409, 'This cohort is not open for attendance');
  const marks = (Array.isArray(req.body?.marks) ? req.body.marks : []).slice(0, 600);
  const roster = await Person.find({ _id: { $in: c.traineeIds } }, { name: 1, code: 1 }).lean();
  const byCode = Object.fromEntries(roster.map(p => [p.code, p]));
  const byPid = Object.fromEntries(roster.map(p => [String(p._id), p]));
  const seen = new Set(s.attendance.map(m => m.clientId).filter(Boolean));
  const lateAt = startOf(s).getTime() + s.lateAfter * 60000;
  const now = Date.now(), earliest = new Date(`${s.date}T00:00:00+01:00`).getTime() - DAY;
  const results = [];
  for (const m of marks) {
    const clientId = str(m?.clientId, 60);
    const raw = str(m?.code, 120).toUpperCase();
    const code = (raw.match(/TRN-[A-Z]{2}-\d{4}-\d{4,}/) || [])[0];   // QR may hold a code or a link containing it
    const p = (code && byCode[code]) || byPid[str(m?.personId, 30)];
    const r = { clientId, code: p?.code || code || raw };
    if (clientId && seen.has(clientId)) { results.push({ ...r, ok: true, duplicate: true, name: p?.name }); continue; }
    if (!p) { results.push({ ...r, ok: false, error: 'Not enrolled in this cohort' }); continue; }
    let at = toDate(m?.at)?.getTime() ?? now;
    if (at > now + 5 * 60000) at = now;
    if (at < earliest) { results.push({ ...r, ok: false, name: p.name, error: 'The scan time is before the session date' }); continue; }
    const method = ['qr', 'manual'].includes(m?.method) ? m.method : 'manual';
    const explicit = method === 'manual' && ATTENDANCE_STATUSES.includes(m?.status) ? m.status : null;
    const note = str(m?.note, 200);
    const existing = s.attendance.find(x => String(x.personId) === String(p._id));
    if (s.status === 'closed') {
      // After closing: only scans made before closing (synced late) or corrections with a note.
      const lateSync = !explicit && at <= s.closedAt.getTime();
      if (!lateSync && !(explicit && note)) { results.push({ ...r, ok: false, name: p.name, error: 'The session is closed: corrections need a note' }); continue; }
    }
    const status = explicit || (at > lateAt ? 'late' : 'present');
    if (existing && !explicit && existing.method !== 'auto') { results.push({ ...r, ok: true, already: true, name: p.name, status: existing.status }); continue; }
    if (existing) s.attendance.pull(existing);
    s.attendance.push({ personId: p._id, code: p.code, status, method, at: new Date(at), by: who(req), note, clientId });
    if (clientId) seen.add(clientId);
    results.push({ ...r, ok: true, name: p.name, status });
  }
  await s.save();
  res.json({ results, attendance: s.attendance, status: s.status });
}));

// ── Assessment results ───────────────────────────────────────────────────────
router.get('/cohorts/:id/assessment', ...view, wrap(async (req, res) => {
  const c = await Cohort.findById(req.params.id).lean().catch(() => null);
  if (!c) return fail(res, 404, 'Cohort not found');
  const codes = await cohortCompetencyCodes(c);
  const [competencies, trainees, results] = await Promise.all([
    Competency.find({ code: { $in: codes } }).lean(),
    Person.find({ _id: { $in: c.traineeIds } }, { name: 1, code: 1, status: 1 }).sort({ name: 1 }).lean(),
    Result.find({ cohortId: c._id }).lean(),
  ]);
  res.json({
    cohort: { _id: c._id, code: c.code, name: c.name, status: c.status, tradeCode: c.tradeCode },
    competencies: codes.map(code => competencies.find(x => x.code === code)).filter(Boolean),
    trainees, results, canManage: canManage(req.user), canVerify: canVerify(req.user), me: String(req.user._id),
  });
}));

function readScores(raw, n) {
  if (!Array.isArray(raw) || raw.length !== n) throw Object.assign(new Error(`Give a score for each of the ${n} criteria`), { name: 'ValidationError' });
  return raw.map(v => {
    if (v === null || v === '' || v === undefined) return null;
    const x = Number(v);
    if (!Number.isInteger(x) || x < 0 || x > 4) throw Object.assign(new Error('Scores run from 0 to 4'), { name: 'ValidationError' });
    return x;
  });
}
const OUTCOMES = ['', 'competent', 'not_yet_competent'];

router.post('/results', ...edit, wrap(async (req, res) => {
  const b = req.body || {};
  const c = await byId(Cohort, b.cohortId);
  if (!c) return fail(res, 404, 'Cohort not found');
  if (c.status !== 'published') return fail(res, 409, 'Assessments are recorded while the cohort is published');
  const p = c.traineeIds.map(String).includes(String(b.personId)) ? await byId(Person, b.personId) : null;
  if (!p) return fail(res, 422, 'This trainee is not enrolled in the cohort');
  const code = str(b.competencyCode, 30).toUpperCase();
  if (!c.competencies.includes(code)) return fail(res, 422, 'This competency is not part of the cohort curriculum');
  const existing = await Result.findOne({ cohortId: c._id, personId: p._id, competencyCode: code });
  if (existing) return res.json({ result: existing });
  const comp = await Competency.findOne({ code }).lean();
  const r = await Result.create({
    cohortId: c._id, personId: p._id, personCode: p.code, competencyCode: code,
    criteria: (comp?.criteria || []).map(text => ({ text, score: null })),
    history: [{ status: 'draft', by: who(req), note: 'Assessment opened' }],
  });
  res.status(201).json({ result: r });
}));

const LOCKED_MSG = 'Signed results are locked. Request an amendment instead.';

router.patch('/results/:id', ...edit, wrap(async (req, res) => {
  const r = await byId(Result, req.params.id);
  if (!r) return fail(res, 404, 'Result not found');
  if (r.status === 'signed') return fail(res, 423, LOCKED_MSG);
  const b = req.body || {};
  if (b.scores !== undefined) readScores(b.scores, r.criteria.length).forEach((v, i) => { r.criteria[i].score = v; });
  if (b.outcome !== undefined) { if (!OUTCOMES.includes(b.outcome)) return fail(res, 422, 'Unknown outcome'); r.outcome = b.outcome; }
  if (b.notes !== undefined) r.notes = str(b.notes, 2000);
  await r.save();
  res.json({ result: r });
}));

router.post('/results/:id/sign', ...edit, auditLog('CDR_RESULT_SIGNED', 'CdrResult'), wrap(async (req, res) => {
  const r = await byId(Result, req.params.id);
  if (!r) return fail(res, 404, 'Result not found');
  if (r.status === 'signed') return fail(res, 409, 'Already signed off');
  const c = await Cohort.findById(r.cohortId, { status: 1 }).lean();
  if (c?.status !== 'published') return fail(res, 409, 'Assessments are signed while the cohort is published');
  if (r.criteria.some(x => x.score === null || x.score === undefined)) return fail(res, 422, 'Score every criterion before signing off');
  if (!r.outcome) return fail(res, 422, 'Choose an outcome before signing off');
  r.status = 'signed';
  r.signedBy = { id: req.user._id, name: who(req), at: new Date() };
  r.history.push({ status: 'signed', by: who(req), note: r.outcome === 'competent' ? 'Competent' : 'Not yet competent' });
  await r.save();
  res.locals.auditEntityId = `${r.personCode} ${r.competencyCode}`;
  res.json({ result: r });
}));

router.post('/results/:id/evidence', ...edit, evidenceUploader.single('file'), scanUploads, auditLog('CDR_RESULT_EVIDENCE', 'CdrResult'), wrap(async (req, res) => {
  const r = await byId(Result, req.params.id);
  if (!r) return fail(res, 404, 'Result not found');
  if (r.status === 'signed') return fail(res, 423, LOCKED_MSG);
  if (!req.file) return fail(res, 400, 'No file uploaded');
  if (r.evidence.length >= 20) return fail(res, 422, 'At most 20 evidence files per result');
  const stored = await photoSvc.storeGenericFile(req.file, `cdr-result-${r._id}`, String(req.user._id));
  r.evidence.push({ fileId: stored.fileId, name: req.file.originalname, kind: 'evidence', mimeType: req.file.mimetype, size: req.file.size });
  await r.save();
  res.status(201).json({ result: r });
}));

router.get('/results/:id/evidence/:fileId', ...view, wrap(async (req, res) => {
  if (!canManage(req.user) && !canVerify(req.user)) return fail(res, 403, 'Not allowed');
  const r = await Result.findById(req.params.id, { evidence: 1 }).lean().catch(() => null);
  const f = r?.evidence?.find(d => String(d.fileId) === req.params.fileId);
  if (!f || !(await photoSvc.streamGenericFile(f.fileId, res))) return fail(res, 404, 'File not found');
}));

router.delete('/results/:id/evidence/:fileId', ...edit, wrap(async (req, res) => {
  const r = await byId(Result, req.params.id);
  const f = r?.evidence?.find(d => String(d.fileId) === req.params.fileId);
  if (!f) return fail(res, 404, 'File not found');
  if (r.status === 'signed') return fail(res, 423, LOCKED_MSG);
  r.evidence.pull(f._id);
  await r.save();
  res.json({ result: r });
}));

router.post('/results/:id/amendments', ...edit, auditLog('CDR_RESULT_AMENDMENT_REQUESTED', 'CdrResult'), wrap(async (req, res) => {
  const r = await byId(Result, req.params.id);
  if (!r) return fail(res, 404, 'Result not found');
  if (r.status !== 'signed') return fail(res, 409, 'Only signed results need an amendment; edit the draft directly');
  if (r.amendments.some(a => a.status === 'pending')) return fail(res, 409, 'An amendment is already waiting for approval');
  const b = req.body || {};
  const reason = str(b.reason, 1000);
  if (reason.length < 10) return fail(res, 422, 'Explain the reason for the amendment');
  const scores = readScores(b.scores, r.criteria.length);
  if (scores.some(v => v === null)) return fail(res, 422, 'Score every criterion');
  const outcome = b.outcome;
  if (!['competent', 'not_yet_competent'].includes(outcome)) return fail(res, 422, 'Choose an outcome');
  const notes = b.notes === undefined ? r.notes : str(b.notes, 2000);
  if (outcome === r.outcome && notes === r.notes && scores.every((v, i) => v === r.criteria[i].score)) return fail(res, 422, 'The amendment does not change anything');
  r.amendments.push({ reason, proposed: { scores, outcome, notes }, requestedBy: { id: req.user._id, name: who(req), at: new Date() } });
  r.history.push({ status: 'amendment requested', by: who(req), note: reason });
  await r.save();
  res.locals.auditEntityId = `${r.personCode} ${r.competencyCode}`;
  res.status(201).json({ result: r });
}));

router.post('/results/:id/amendments/:aid/decide', ...view, requireVerify, auditLog('CDR_RESULT_AMENDMENT_DECIDED', 'CdrResult'), wrap(async (req, res) => {
  const r = await byId(Result, req.params.id);
  const a = r?.amendments?.id(req.params.aid);
  if (!a) return fail(res, 404, 'Amendment not found');
  if (a.status !== 'pending') return fail(res, 409, `This amendment was already ${a.status}`);
  if (String(a.requestedBy?.id) === String(req.user._id)) return fail(res, 403, 'You asked for this amendment, so another supervisor must decide it');
  const decision = req.body?.decision, note = str(req.body?.note, 500);
  if (!['approved', 'rejected'].includes(decision)) return fail(res, 422, 'Decision must be approved or rejected');
  if (decision === 'rejected' && !note) return fail(res, 422, 'Give a reason for rejecting');
  a.status = decision;
  a.decidedBy = { id: req.user._id, name: who(req), at: new Date() };
  a.decisionNote = note;
  if (decision === 'approved') {
    a.proposed.scores.forEach((v, i) => { if (r.criteria[i]) r.criteria[i].score = v; });
    r.outcome = a.proposed.outcome;
    r.notes = a.proposed.notes ?? r.notes;
  }
  r.history.push({ status: `amendment ${decision}`, by: who(req), note });
  await r.save();
  res.locals.auditEntityId = `${r.personCode} ${r.competencyCode}`;
  res.json({ result: r });
}));

router.get('/amendments', ...view, wrap(async (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
  const rows = await Result.find({ 'amendments.status': status }).sort({ updatedAt: -1 }).limit(200).lean();
  const [cohorts, people] = await Promise.all([
    Cohort.find({ _id: { $in: rows.map(r => r.cohortId) } }, { code: 1, name: 1 }).lean(),
    Person.find({ _id: { $in: rows.map(r => r.personId) } }, { name: 1, code: 1 }).lean(),
  ]);
  const cm = Object.fromEntries(cohorts.map(c => [String(c._id), c])), pm = Object.fromEntries(people.map(p => [String(p._id), p]));
  const out = [];
  for (const r of rows) for (const a of r.amendments.filter(x => x.status === status)) {
    out.push({ resultId: r._id, amendment: a, competencyCode: r.competencyCode, cohort: cm[String(r.cohortId)], trainee: pm[String(r.personId)],
      current: { scores: r.criteria.map(x => x.score), outcome: r.outcome, criteria: r.criteria.map(x => x.text) } });
  }
  res.json({ amendments: out, canVerify: canVerify(req.user), me: String(req.user._id) });
}));

// ── Progress for a person (People profile) ───────────────────────────────────
router.get('/people/:id/progress', ...view, wrap(async (req, res) => {
  const p = await Person.findById(req.params.id, { kind: 1 }).lean().catch(() => null);
  if (!p) return fail(res, 404, 'Person not found');
  const field = p.kind === 'trainer' ? 'trainerIds' : 'traineeIds';
  const cohorts = await Cohort.find({ [field]: p._id }).sort({ startDate: -1 }).lean();
  if (p.kind === 'trainer') return res.json({ cohorts: await cohortRows(cohorts) });
  const [att, results] = await Promise.all([personAttendance([p._id]), Result.find({ personId: p._id }, { competencyCode: 1, outcome: 1, status: 1, cohortId: 1, signedBy: 1 }).lean()]);
  const total = new Set(cohorts.flatMap(c => c.competencies)).size;
  const competent = new Set(results.filter(r => r.status === 'signed' && r.outcome === 'competent').map(r => r.competencyCode)).size;
  res.json({ cohorts: await cohortRows(cohorts), attendance: att[String(p._id)] || null, competencies: { competent, total }, results });
}));

module.exports = router;

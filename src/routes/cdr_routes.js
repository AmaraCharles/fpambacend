'use strict';
// ── BUILDING TRAINING & MAINTENANCE CAPACITY DEVELOPMENT REGISTRY (staff) ────
// Mount at: app.use('/api/cdr', require('./routes/cdr_routes'));
//
// GET    /summary                         dashboard figures and alerts (incl. phase 2 cohorts/attendance)
// Phase 2 (cohorts, attendance, assessment) lives in cdr_assessment_routes.js.
// Schools:      GET / POST /schools · GET / PATCH /schools/:id · POST /schools/:id/submit
//               POST /schools/:id/verify { decision: verified|rejected, note } · POST /schools/:id/suspend { note }
//               POST /schools/:id/documents (multipart "file", kind) · GET|DELETE /schools/:id/documents/:fileId
// Programmes:   GET / POST /programmes · GET / PATCH /programmes/:id · POST /programmes/:id/curriculum
//               POST /programmes/:id/status { status } · POST /programmes/starters
// Competencies: GET / POST /competencies · PATCH /competencies/:id
// People:       GET / POST /people · GET / PATCH /people/:id · POST /people/:id/verify (trainers)
//               POST /people/:id/evidence · GET /people/:id/evidence/:fileId
//
// Viewing: any FPAM staff (not MDA Agents). Changes: System Admin or the
// Building Training & Maintenance division ('All' = cross-division roles).
// Verifying schools and trainers: System Admin, or a Sub-Head/Supervisor in the
// division — and never the person who registered the record.

const router = require('express').Router();
const { School, Programme, Competency, Person, Cohort, Result, Certificate, SCHOOL_STATUSES } = require('../models/Cdr');
const { cohortAttendance, completionRate } = require('../services/cdrProgress');
const { STATES, ZONES, zoneOf, registryId } = require('../utils/cdr');
const { authenticate } = require('../middleware/auth');
const { resolvePermissions } = require('../middleware/resolvePermissions');
const { auditLog } = require('../middleware/auditMiddleware');
const { evidenceUploader } = require('../middleware/upload');
const { scanUploads } = require('../middleware/fileScan');
const photoSvc = require('../services/photoService');
const { schoolFields, missingForSubmit, STARTER_PROGRAMMES } = require('../services/cdrService');

const BTM = 'Building Training & Maintenance';
const canManage = u => u.role === 'System Admin' || u.division === BTM || u.division === 'All';
const canVerify = u => u.role === 'System Admin' || (['Sub-Head', 'Supervisor'].includes(u.role) && (u.division === BTM || u.division === 'All'));

function staffOnly(req, res, next) {
  if (req.user.role === 'MDA Agent') return res.status(403).json({ error: 'Not available to MDA accounts' });
  next();
}
const requireManage = (req, res, next) => (canManage(req.user) ? next()
  : res.status(403).json({ error: `Only System Admin or the ${BTM} division can make changes here` }));
const requireVerify = (req, res, next) => (canVerify(req.user) ? next()
  : res.status(403).json({ error: `Only a Sub-Head or Supervisor in the ${BTM} division, or a System Admin, can verify` }));
const view = [authenticate, resolvePermissions, staffOnly];
const edit = [...view, requireManage];

const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const date = v => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d : null; };
const who = req => req.user.name || req.user.email || 'Staff';
const wrap = fn => async (req, res) => {
  try { await fn(req, res); }
  catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'That code is already in use' });
    res.status(err.name === 'ValidationError' || err.name === 'CastError' ? 422 : 500).json({ error: err.message });
  }
};
const byId = (Model, id) => Model.findById(id).catch(() => null);
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── Summary (dashboard) ──────────────────────────────────────────────────────
router.get('/summary', ...view, wrap(async (req, res) => {
  const now = new Date(), in30 = new Date(Date.now() + 30 * 86400000), yearAgo = new Date(Date.now() - 365 * 86400000);
  const [schoolCounts, verifiedSchools, programmes, trainers, traineesActive, expiring, pendingTrainers, staleSchools, traineesByState] = await Promise.all([
    School.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    School.find({ status: 'verified' }, { state: 1, condition: 1 }).lean(),
    Programme.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Person.countDocuments({ kind: 'trainer', status: 'verified' }),
    Person.countDocuments({ kind: 'trainee', status: 'active' }),
    Person.countDocuments({ kind: 'trainer', status: 'verified', licenceExpiry: { $gte: now, $lte: in30 } }),
    Person.countDocuments({ kind: 'trainer', status: 'pending' }),
    School.countDocuments({ status: 'verified', lastVerifiedAt: { $lt: yearAgo } }),
    Person.aggregate([{ $match: { kind: 'trainee', status: 'active' } }, { $group: { _id: '$state', n: { $sum: 1 } } }]),
  ]);
  // Phase 2: cohorts, attendance (closed sessions in the last 30 days) and completion.
  const [cohortCounts, running, pendingAmendments, completion, certCounts] = await Promise.all([
    Cohort.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Cohort.find({ status: 'published' }, { _id: 1 }).lean(),
    Result.countDocuments({ 'amendments.status': 'pending' }),
    completionRate(),
    Certificate.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const certs = Object.fromEntries(certCounts.map(c => [c._id, c.n]));
  const att30 = await cohortAttendance(running.map(c => c._id), new Date(Date.now() - 30 * 86400000));
  const tot = Object.values(att30).reduce((a, x) => ({ p: a.p + x.present + x.late, d: a.d + x.present + x.late + x.absent }), { p: 0, d: 0 });
  const lowAttendance = Object.values(att30).filter(x => x.rate !== null && x.rate < 80).length;
  const cc = Object.fromEntries(cohortCounts.map(c => [c._id, c.n]));
  const sc = Object.fromEntries(schoolCounts.map(c => [c._id, c.n]));
  const pc = Object.fromEntries(programmes.map(c => [c._id, c.n]));
  const zones = Object.keys(ZONES).map(z => ({ zone: z, schools: 0, trainees: 0 }));
  const zi = Object.fromEntries(zones.map(z => [z.zone, z]));
  verifiedSchools.forEach(s => { const z = zoneOf(s.state); if (z) zi[z].schools++; });
  traineesByState.forEach(t => { const z = zoneOf(t._id); if (z) zi[z].trainees += t.n; });
  const cond = { Good: 0, Fair: 0, Poor: 0, Critical: 0 };
  verifiedSchools.forEach(s => { if (cond[s.condition] !== undefined) cond[s.condition]++; });
  const alerts = [];
  if (sc.pending) alerts.push({ level: 'warning', text: `${sc.pending} school registration${sc.pending === 1 ? '' : 's'} awaiting verification`, link: '/btm/schools?status=pending' });
  if (pendingTrainers) alerts.push({ level: 'warning', text: `${pendingTrainers} trainer${pendingTrainers === 1 ? '' : 's'} awaiting verification`, link: '/btm/people?kind=trainer&status=pending' });
  if (expiring) alerts.push({ level: 'warning', text: `${expiring} trainer licence${expiring === 1 ? '' : 's'} expire within 30 days`, link: '/btm/people?kind=trainer&expiring=1' });
  if (staleSchools) alerts.push({ level: 'notice', text: `${staleSchools} verified school${staleSchools === 1 ? ' has' : 's have'} not been re-verified in 12 months`, link: '/btm/schools?status=verified' });
  if (cond.Critical || cond.Poor) alerts.push({ level: cond.Critical ? 'critical' : 'notice', text: `${cond.Critical + cond.Poor} school facilit${cond.Critical + cond.Poor === 1 ? 'y is' : 'ies are'} in poor or critical condition`, link: '/btm/schools?status=verified' });
  if (lowAttendance) alerts.push({ level: 'notice', text: `${lowAttendance} cohort${lowAttendance === 1 ? ' is' : 's are'} below 80% attendance`, link: '/btm/assessment?low=1' });
  if (pendingAmendments) alerts.push({ level: 'warning', text: `${pendingAmendments} result amendment${pendingAmendments === 1 ? '' : 's'} awaiting supervisor approval`, link: '/btm/assessment?tab=amendments' });
  if (certs.requested) alerts.push({ level: 'warning', text: `${certs.requested} certificate${certs.requested === 1 ? '' : 's'} awaiting approval`, link: '/btm/certificates' });
  res.json({
    certificates: { issued: certs.issued || 0, requested: certs.requested || 0, revoked: certs.revoked || 0 },
    cohorts: { running: cc.published || 0, planning: cc.planning || 0, completed: cc.completed || 0 },
    attendanceRate: tot.d ? Math.round((tot.p / tot.d) * 100) : null,
    completionRate: completion,
    schools: { verified: sc.verified || 0, pending: sc.pending || 0, draft: sc.draft || 0, rejected: sc.rejected || 0, suspended: sc.suspended || 0 },
    programmes: { published: pc.published || 0, draft: pc.draft || 0 },
    trainers: { verified: trainers, pending: pendingTrainers, expiringSoon: expiring },
    trainees: { active: traineesActive },
    zones, condition: cond, alerts,
    canManage: canManage(req.user), canVerify: canVerify(req.user),
    options: { states: STATES },
  });
}));

// ── Schools ──────────────────────────────────────────────────────────────────
const schoolList = s => ({ _id: s._id, code: s.code || null, name: s.name, state: s.state, lga: s.lga, status: s.status, source: s.source,
  ownership: s.ownership, condition: s.condition, workshopCount: s.workshopCount, traineeCapacity: s.traineeCapacity,
  trainerCount: s.trainerCount, trades: s.trades, lastVerifiedAt: s.lastVerifiedAt, updatedAt: s.updatedAt });

router.get('/schools', ...view, wrap(async (req, res) => {
  const q = {};
  if (SCHOOL_STATUSES.includes(req.query.status)) q.status = req.query.status;
  if (req.query.state) q.state = str(req.query.state, 60);
  if (req.query.trade) q.trades = str(req.query.trade, 20).toUpperCase();
  const t = str(req.query.q, 80);
  if (t) { const re = new RegExp(escapeRe(t), 'i'); q.$or = [{ name: re }, { code: re }, { lga: re }]; }
  const schools = await School.find(q, { portalTokenHash: 0, history: 0 }).sort({ updatedAt: -1 }).limit(1000).lean();
  res.json({ schools: schools.map(schoolList) });
}));

router.get('/schools/:id', ...view, wrap(async (req, res) => {
  const s = await School.findById(req.params.id, { portalTokenHash: 0 }).lean().catch(() => null);
  if (!s) return res.status(404).json({ error: 'School not found' });
  const [trainers, trainees] = await Promise.all([
    Person.countDocuments({ schoolId: s._id, kind: 'trainer' }), Person.countDocuments({ schoolId: s._id, kind: 'trainee', status: 'active' }),
  ]);
  res.json({ school: s, counts: { trainers, trainees }, canManage: canManage(req.user), canVerify: canVerify(req.user) });
}));

router.post('/schools', ...edit, auditLog('CDR_SCHOOL_CREATED', 'CdrSchool'), wrap(async (req, res) => {
  const f = schoolFields(req.body || {});
  if (!f.name) return res.status(422).json({ error: 'Give the school a name' });
  const s = await School.create({ ...f, source: 'staff', status: 'draft', createdBy: req.user._id, history: [{ status: 'draft', by: who(req), note: 'Registered by staff' }] });
  res.locals.auditEntityId = String(s._id);
  res.status(201).json({ school: s });
}));

router.patch('/schools/:id', ...edit, auditLog('CDR_SCHOOL_UPDATED', 'CdrSchool'), wrap(async (req, res) => {
  const s = await byId(School, req.params.id);
  if (!s) return res.status(404).json({ error: 'School not found' });
  s.set(schoolFields(req.body || {}));
  await s.save();
  res.locals.auditEntityId = s.code || String(s._id);
  res.json({ school: s });
}));

router.post('/schools/:id/submit', ...edit, auditLog('CDR_SCHOOL_SUBMITTED', 'CdrSchool'), wrap(async (req, res) => {
  const s = await byId(School, req.params.id);
  if (!s) return res.status(404).json({ error: 'School not found' });
  if (!['draft', 'rejected'].includes(s.status)) return res.status(409).json({ error: `This school is already ${s.status}` });
  const missing = missingForSubmit(s);
  if (missing.length) return res.status(422).json({ error: `Complete these before submitting: ${missing.join(', ')}`, missing });
  if (!s.code) s.code = await registryId('SCH', s.state);
  s.status = 'pending';
  s.history.push({ status: 'pending', by: who(req), note: 'Submitted for verification' });
  await s.save();
  res.locals.auditEntityId = s.code;
  res.json({ school: s });
}));

router.post('/schools/:id/verify', ...view, requireVerify, auditLog('CDR_SCHOOL_VERIFIED', 'CdrSchool'), wrap(async (req, res) => {
  const s = await byId(School, req.params.id);
  if (!s) return res.status(404).json({ error: 'School not found' });
  if (s.status !== 'pending') return res.status(409).json({ error: 'Only schools awaiting verification can be verified or rejected' });
  if (s.createdBy && String(s.createdBy) === String(req.user._id)) return res.status(403).json({ error: 'You registered this school, so someone else must verify it' });
  const decision = req.body?.decision, note = str(req.body?.note, 500);
  if (!['verified', 'rejected'].includes(decision)) return res.status(422).json({ error: 'Decision must be verified or rejected' });
  if (decision === 'rejected' && !note) return res.status(422).json({ error: 'Give a reason for rejecting' });
  s.status = decision;
  s.verification = { by: req.user._id, byName: who(req), at: new Date(), note };
  if (decision === 'verified') s.lastVerifiedAt = new Date();
  s.history.push({ status: decision, by: who(req), note });
  await s.save();
  res.locals.auditEntityId = s.code;
  res.json({ school: s });
}));

router.post('/schools/:id/suspend', ...view, requireVerify, auditLog('CDR_SCHOOL_SUSPENDED', 'CdrSchool'), wrap(async (req, res) => {
  const s = await byId(School, req.params.id);
  if (!s) return res.status(404).json({ error: 'School not found' });
  const note = str(req.body?.note, 500);
  if (!note) return res.status(422).json({ error: 'Give a reason' });
  const reinstate = s.status === 'suspended';
  if (!reinstate && s.status !== 'verified') return res.status(409).json({ error: 'Only verified schools can be suspended' });
  s.status = reinstate ? 'verified' : 'suspended';
  s.history.push({ status: s.status, by: who(req), note: reinstate ? `Reinstated: ${note}` : note });
  await s.save();
  res.locals.auditEntityId = s.code;
  res.json({ school: s });
}));

router.post('/schools/:id/documents', ...edit, evidenceUploader.single('file'), scanUploads, auditLog('CDR_SCHOOL_DOCUMENT', 'CdrSchool'), wrap(async (req, res) => {
  const s = await byId(School, req.params.id);
  if (!s) return res.status(404).json({ error: 'School not found' });
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const stored = await photoSvc.storeGenericFile(req.file, `cdr-school-${s._id}`, String(req.user._id));
  s.documents.push({ fileId: stored.fileId, name: req.file.originalname, kind: str(req.body?.kind, 30) || 'other', mimeType: req.file.mimetype, size: req.file.size });
  await s.save();
  res.status(201).json({ documents: s.documents });
}));

router.get('/schools/:id/documents/:fileId', ...view, wrap(async (req, res) => {
  const s = await School.findById(req.params.id, { documents: 1 }).lean().catch(() => null);
  const doc = s?.documents?.find(d => String(d.fileId) === req.params.fileId);
  if (!doc || !(await photoSvc.streamGenericFile(doc.fileId, res))) return res.status(404).json({ error: 'Document not found' });
}));

router.delete('/schools/:id/documents/:fileId', ...edit, wrap(async (req, res) => {
  const s = await byId(School, req.params.id);
  const doc = s?.documents?.find(d => String(d.fileId) === req.params.fileId);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  s.documents.pull(doc._id);
  await s.save();
  res.json({ documents: s.documents });
}));

// ── Programmes & trades ──────────────────────────────────────────────────────
function programmeFields(b) {
  const out = {};
  if (b.name !== undefined) out.name = str(b.name, 160);
  if (b.trade !== undefined) out.trade = str(b.trade, 80);
  if (b.level !== undefined) out.level = str(b.level, 40);
  if (b.totalHours !== undefined) out.totalHours = b.totalHours === '' || b.totalHours === null ? undefined : Number(b.totalHours);
  if (b.delivery !== undefined) out.delivery = b.delivery;
  if (b.assessmentMode !== undefined) out.assessmentMode = str(b.assessmentMode, 80);
  return out;
}

router.get('/programmes', ...view, wrap(async (req, res) => {
  const q = {};
  if (['draft', 'published', 'retired'].includes(req.query.status)) q.status = req.query.status;
  const programmes = await Programme.find(q).sort({ trade: 1, level: 1 }).lean();
  res.json({ programmes, starters: STARTER_PROGRAMMES.map(p => p.tradeCode) });
}));

router.get('/programmes/:id', ...view, wrap(async (req, res) => {
  const p = await Programme.findById(req.params.id).lean().catch(() => null);
  if (!p) return res.status(404).json({ error: 'Programme not found' });
  const current = p.curriculum[p.curriculum.length - 1];
  const competencies = current ? await Competency.find({ code: { $in: current.competencies } }).lean() : [];
  res.json({ programme: p, competencies });
}));

router.post('/programmes', ...edit, auditLog('CDR_PROGRAMME_CREATED', 'CdrProgramme'), wrap(async (req, res) => {
  const b = req.body || {};
  const tradeCode = str(b.tradeCode, 20).toUpperCase();
  if (!/^[A-Z]{2,5}-\d{2}$/.test(tradeCode)) return res.status(422).json({ error: 'Trade code must look like ELC-02 (letters, dash, two digits)' });
  const f = programmeFields(b);
  if (!f.name || !f.trade) return res.status(422).json({ error: 'Name and trade are required' });
  const p = await Programme.create({ ...f, tradeCode, createdBy: req.user._id });
  res.locals.auditEntityId = p.tradeCode;
  res.status(201).json({ programme: p });
}));

router.patch('/programmes/:id', ...edit, auditLog('CDR_PROGRAMME_UPDATED', 'CdrProgramme'), wrap(async (req, res) => {
  const p = await byId(Programme, req.params.id);
  if (!p) return res.status(404).json({ error: 'Programme not found' });
  if (req.body?.tradeCode && str(req.body.tradeCode, 20).toUpperCase() !== p.tradeCode) return res.status(422).json({ error: 'The trade code cannot be changed' });
  p.set(programmeFields(req.body || {}));
  await p.save();
  res.locals.auditEntityId = p.tradeCode;
  res.json({ programme: p });
}));

// A new curriculum version: earlier versions are kept unchanged.
router.post('/programmes/:id/curriculum', ...edit, auditLog('CDR_CURRICULUM_VERSION', 'CdrProgramme'), wrap(async (req, res) => {
  const p = await byId(Programme, req.params.id);
  if (!p) return res.status(404).json({ error: 'Programme not found' });
  const b = req.body || {};
  const units = (Array.isArray(b.units) ? b.units : []).map(u => ({ title: str(u?.title, 160), hours: u?.hours === '' || u?.hours == null ? undefined : Number(u.hours) })).filter(u => u.title);
  if (!units.length) return res.status(422).json({ error: 'Add at least one curriculum unit' });
  const codes = [...new Set((Array.isArray(b.competencies) ? b.competencies : []).map(c => str(c, 30).toUpperCase()).filter(Boolean))];
  const known = await Competency.countDocuments({ code: { $in: codes } });
  if (known !== codes.length) return res.status(422).json({ error: 'One or more competency codes are not in the catalogue' });
  p.curriculum.push({ version: (p.curriculum.at(-1)?.version || 0) + 1, units, competencies: codes, note: str(b.note, 300), by: who(req) });
  const hours = units.reduce((n, u) => n + (u.hours || 0), 0);
  if (hours) p.totalHours = hours;
  await p.save();
  res.locals.auditEntityId = p.tradeCode;
  res.json({ programme: p });
}));

router.post('/programmes/:id/status', ...edit, auditLog('CDR_PROGRAMME_STATUS', 'CdrProgramme'), wrap(async (req, res) => {
  const p = await byId(Programme, req.params.id);
  if (!p) return res.status(404).json({ error: 'Programme not found' });
  const status = req.body?.status;
  if (!['draft', 'published', 'retired'].includes(status)) return res.status(422).json({ error: 'Unknown status' });
  if (status === 'published' && !p.curriculum.length) return res.status(422).json({ error: 'Add a curriculum before publishing' });
  p.status = status;
  await p.save();
  res.locals.auditEntityId = p.tradeCode;
  res.json({ programme: p });
}));

// Adds the starter trades that aren't there yet (as drafts, to be reviewed).
router.post('/programmes/starters', ...edit, auditLog('CDR_PROGRAMME_STARTERS', 'CdrProgramme'), wrap(async (req, res) => {
  const existing = new Set((await Programme.find({}, { tradeCode: 1 }).lean()).map(p => p.tradeCode));
  const add = STARTER_PROGRAMMES.filter(p => !existing.has(p.tradeCode)).map(p => ({ ...p, status: 'draft', createdBy: req.user._id }));
  if (add.length) await Programme.insertMany(add);
  res.json({ added: add.length });
}));

// ── Competencies ─────────────────────────────────────────────────────────────
function competencyFields(b) {
  const out = {};
  if (b.title !== undefined) out.title = str(b.title, 160);
  if (b.tradeCode !== undefined) out.tradeCode = str(b.tradeCode, 20).toUpperCase();
  if (b.knowledge !== undefined) out.knowledge = str(b.knowledge, 1000);
  if (b.criteria !== undefined) out.criteria = (Array.isArray(b.criteria) ? b.criteria : String(b.criteria).split('\n')).map(c => str(c, 300)).filter(Boolean).slice(0, 20);
  if (b.tools !== undefined) out.tools = str(b.tools, 500);
  if (b.hse !== undefined) out.hse = str(b.hse, 500);
  if (b.assessment !== undefined) out.assessment = str(b.assessment, 300);
  if (b.status !== undefined && ['active', 'retired'].includes(b.status)) out.status = b.status;
  return out;
}

router.get('/competencies', ...view, wrap(async (req, res) => {
  const q = {};
  if (req.query.tradeCode) q.tradeCode = str(req.query.tradeCode, 20).toUpperCase();
  res.json({ competencies: await Competency.find(q).sort({ code: 1 }).lean() });
}));

router.post('/competencies', ...edit, auditLog('CDR_COMPETENCY_CREATED', 'CdrCompetency'), wrap(async (req, res) => {
  const code = str(req.body?.code, 30).toUpperCase();
  if (!/^[A-Z]{2,5}-[A-Z]{2,5}-\d{2}$/.test(code)) return res.status(422).json({ error: 'Code must look like ELC-TST-07' });
  const f = competencyFields(req.body || {});
  if (!f.title) return res.status(422).json({ error: 'Give the competency a title' });
  if (!f.criteria?.length) return res.status(422).json({ error: 'Add at least one practical criterion' });
  const c = await Competency.create({ ...f, code });
  res.locals.auditEntityId = c.code;
  res.status(201).json({ competency: c });
}));

router.patch('/competencies/:id', ...edit, auditLog('CDR_COMPETENCY_UPDATED', 'CdrCompetency'), wrap(async (req, res) => {
  const c = await byId(Competency, req.params.id);
  if (!c) return res.status(404).json({ error: 'Competency not found' });
  if (req.body?.code && str(req.body.code, 30).toUpperCase() !== c.code) return res.status(422).json({ error: 'The competency code cannot be changed' });
  c.set(competencyFields(req.body || {}));
  await c.save();
  res.locals.auditEntityId = c.code;
  res.json({ competency: c });
}));

// ── People: trainers & trainees ──────────────────────────────────────────────
const TRAINER_STATUSES = ['pending', 'verified', 'suspended'];
const TRAINEE_STATUSES = ['active', 'completed', 'withdrawn'];
async function personFields(b, kind) {
  const out = {};
  for (const [k, max] of [['name', 160], ['phone', 30], ['email', 160], ['idNumber', 40], ['licenceNumber', 60]]) if (b[k] !== undefined) out[k] = str(b[k], max);
  if (b.gender !== undefined) out.gender = ['Female', 'Male', 'Prefer not to say'].includes(b.gender) ? b.gender : '';
  if (b.state !== undefined) out.state = STATES.includes(b.state) ? b.state : '';
  if (b.trades !== undefined) out.trades = (Array.isArray(b.trades) ? b.trades : []).map(t => str(t, 20).toUpperCase()).filter(Boolean).slice(0, 10);
  if (b.licenceExpiry !== undefined) out.licenceExpiry = date(b.licenceExpiry);
  if (b.enrolledAt !== undefined) out.enrolledAt = date(b.enrolledAt);
  if (b.schoolId !== undefined) {
    if (!b.schoolId) out.schoolId = null;
    else {
      const s = await School.findById(b.schoolId, { _id: 1 }).lean().catch(() => null);
      if (!s) throw Object.assign(new Error('Choose a school from the registry'), { name: 'ValidationError' });
      out.schoolId = s._id;
    }
  }
  if (b.status !== undefined && kind === 'trainee' && TRAINEE_STATUSES.includes(b.status)) out.status = b.status;
  return out;
}
const personView = (p, full) => {
  const out = { _id: p._id, code: p.code, kind: p.kind, name: p.name, state: p.state, schoolId: p.schoolId, trades: p.trades, status: p.status,
    licenceExpiry: p.licenceExpiry, enrolledAt: p.enrolledAt, updatedAt: p.updatedAt, evidenceCount: (p.evidence || []).length };
  if (full) Object.assign(out, { gender: p.gender, phone: p.phone, email: p.email, idNumber: p.idNumber, licenceNumber: p.licenceNumber, consent: p.consent, evidence: p.evidence, history: p.history });
  return out;
};

router.get('/people', ...view, wrap(async (req, res) => {
  const q = {};
  if (['trainer', 'trainee'].includes(req.query.kind)) q.kind = req.query.kind;
  if (req.query.status) q.status = str(req.query.status, 20);
  if (req.query.schoolId) q.schoolId = req.query.schoolId;
  if (req.query.expiring === '1') q.licenceExpiry = { $gte: new Date(), $lte: new Date(Date.now() + 30 * 86400000) };
  const t = str(req.query.q, 80);
  if (t) { const re = new RegExp(escapeRe(t), 'i'); q.$or = [{ name: re }, { code: re }]; }
  const people = await Person.find(q).sort({ updatedAt: -1 }).limit(1000).lean();
  const schools = await School.find({ _id: { $in: [...new Set(people.map(p => p.schoolId).filter(Boolean).map(String))] } }, { name: 1, code: 1 }).lean();
  const sn = Object.fromEntries(schools.map(s => [String(s._id), s.name]));
  res.json({ people: people.map(p => ({ ...personView(p), schoolName: p.schoolId ? sn[String(p.schoolId)] || '' : '' })) });
}));

router.get('/people/:id', ...view, wrap(async (req, res) => {
  const p = await Person.findById(req.params.id).lean().catch(() => null);
  if (!p) return res.status(404).json({ error: 'Person not found' });
  const school = p.schoolId ? await School.findById(p.schoolId, { name: 1, code: 1 }).lean() : null;
  // Contact and ID details are only shown to people who can manage the registry.
  res.json({ person: { ...personView(p, canManage(req.user)), schoolName: school?.name || '' }, canManage: canManage(req.user), canVerify: canVerify(req.user) });
}));

router.post('/people', ...edit, auditLog('CDR_PERSON_CREATED', 'CdrPerson'), wrap(async (req, res) => {
  const b = req.body || {};
  const kind = b.kind;
  if (!['trainer', 'trainee'].includes(kind)) return res.status(422).json({ error: 'Choose trainer or trainee' });
  const f = await personFields(b, kind);
  if (!f.name) return res.status(422).json({ error: 'Name is required' });
  if (!f.state) return res.status(422).json({ error: 'Choose a state' });
  if (kind === 'trainee' && !b.consent) return res.status(422).json({ error: "Record the trainee's consent to hold their data" });
  const p = await Person.create({
    ...f, kind, code: await registryId(kind === 'trainer' ? 'TNR' : 'TRN', f.state),
    status: kind === 'trainer' ? 'pending' : (f.status || 'active'),
    consent: kind === 'trainee' ? { given: true, at: new Date(), by: who(req) } : undefined,
    history: [{ status: kind === 'trainer' ? 'pending' : 'active', by: who(req), note: 'Registered' }], createdBy: req.user._id,
  });
  res.locals.auditEntityId = p.code;
  res.status(201).json({ person: personView(p.toObject(), true) });
}));

router.patch('/people/:id', ...edit, auditLog('CDR_PERSON_UPDATED', 'CdrPerson'), wrap(async (req, res) => {
  const p = await byId(Person, req.params.id);
  if (!p) return res.status(404).json({ error: 'Person not found' });
  const before = p.status;
  p.set(await personFields(req.body || {}, p.kind));
  if (p.status !== before) p.history.push({ status: p.status, by: who(req), note: str(req.body?.note, 300) });
  await p.save();
  res.locals.auditEntityId = p.code;
  res.json({ person: personView(p.toObject(), true) });
}));

router.post('/people/:id/verify', ...view, requireVerify, auditLog('CDR_TRAINER_VERIFIED', 'CdrPerson'), wrap(async (req, res) => {
  const p = await byId(Person, req.params.id);
  if (!p || p.kind !== 'trainer') return res.status(404).json({ error: 'Trainer not found' });
  if (String(p.createdBy) === String(req.user._id)) return res.status(403).json({ error: 'You registered this trainer, so someone else must verify them' });
  const status = req.body?.status, note = str(req.body?.note, 300);
  if (!TRAINER_STATUSES.includes(status) || status === 'pending') return res.status(422).json({ error: 'Status must be verified or suspended' });
  if (status === 'verified' && !p.licenceNumber) return res.status(422).json({ error: 'Record the trainer\'s licence number first' });
  if (status === 'suspended' && !note) return res.status(422).json({ error: 'Give a reason' });
  p.status = status;
  p.history.push({ status, by: who(req), note });
  await p.save();
  res.locals.auditEntityId = p.code;
  res.json({ person: personView(p.toObject(), true) });
}));

router.post('/people/:id/evidence', ...edit, evidenceUploader.single('file'), scanUploads, auditLog('CDR_PERSON_EVIDENCE', 'CdrPerson'), wrap(async (req, res) => {
  const p = await byId(Person, req.params.id);
  if (!p) return res.status(404).json({ error: 'Person not found' });
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const stored = await photoSvc.storeGenericFile(req.file, `cdr-person-${p._id}`, String(req.user._id));
  p.evidence.push({ fileId: stored.fileId, name: req.file.originalname, kind: str(req.body?.kind, 30) || 'other', mimeType: req.file.mimetype, size: req.file.size });
  await p.save();
  res.status(201).json({ evidence: p.evidence });
}));

router.get('/people/:id/evidence/:fileId', ...view, requireManage, wrap(async (req, res) => {
  const p = await Person.findById(req.params.id, { evidence: 1 }).lean().catch(() => null);
  const doc = p?.evidence?.find(d => String(d.fileId) === req.params.fileId);
  if (!doc || !(await photoSvc.streamGenericFile(doc.fileId, res))) return res.status(404).json({ error: 'File not found' });
}));

module.exports = router;
// Shared with the phase 2 routes (cdr_assessment_routes.js).
Object.assign(module.exports, { canManage, canVerify, view, edit, requireVerify, wrap, str, who, byId });

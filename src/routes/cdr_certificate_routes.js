'use strict';
// ── TRAINING REGISTRY, PHASE 3: certificates and skills passports (staff) ────
// Mounted at /api/cdr next to cdr_routes.js (same access rules).
//
// GET  /cohorts/:id/eligibility            each trainee: eligible? reasons, certificate
// POST /certificates { cohortId, personIds } request certificates for eligible trainees
// GET  /certificates?status=&cohortId=&personId=&q=
// GET  /certificates/:id
// POST /certificates/:id/decide { decision: approved|rejected, note }   approver ≠ requester
// POST /certificates/:id/revoke { reason }
// GET  /people/:id/passport                 passport link status (never the link itself)
// POST /people/:id/passport                 create a new share link (replaces any old one); returns the token once
// POST /people/:id/passport/revoke
// PATCH /people/:id/passport { detail }     detail (competencies, training history) only with the trainee's consent
//
// Eligibility: the cohort is running or completed; the trainee is signed off
// Competent in every competency of the cohort, with no amendment pending; and
// attended at least 75% of the cohort's closed sessions (when any were held).

const crypto = require('crypto');
const router = require('express').Router();
const { Certificate, Cohort, Person, Programme, School, Competency, Result, CERT_STATUSES } = require('../models/Cdr');
const { nextSeq } = require('../utils/cdr');
const { auditLog } = require('../middleware/auditMiddleware');
const { personAttendance } = require('../services/cdrProgress');
const { canManage, canVerify, view, edit, requireVerify, wrap, str, who, byId } = require('./cdr_routes');

const MIN_ATTENDANCE = 75;
const fail = (res, code, error, extra) => res.status(code).json({ error, ...extra });
const me = req => ({ id: req.user._id, name: who(req), at: new Date() });
const hash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const CHECK_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O or 1/I
const checkCode = () => Array.from(crypto.randomBytes(6), b => CHECK_ALPHABET[b % CHECK_ALPHABET.length]).join('');
const verifyRef = c => (c.number && c.checkCode ? `${c.number}-${c.checkCode}` : null);

// { [personId]: { eligible, reasons[], certificate } } for trainees of a cohort.
async function eligibility(c, personIds = c.traineeIds) {
  const ids = personIds.map(String);
  const [people, results, att, certs] = await Promise.all([
    Person.find({ _id: { $in: ids } }, { name: 1, code: 1, status: 1 }).lean(),
    Result.find({ cohortId: c._id, personId: { $in: ids } }, { personId: 1, competencyCode: 1, status: 1, outcome: 1, amendments: 1 }).lean(),
    personAttendance(ids.map(id => c.traineeIds.find(t => String(t) === id)).filter(Boolean), c._id),
    Certificate.find({ cohortId: c._id, personId: { $in: ids }, status: { $in: ['requested', 'issued'] } }, { status: 1, number: 1, personId: 1 }).lean(),
  ]);
  const out = {};
  for (const p of people) {
    const id = String(p._id), reasons = [];
    if (!c.traineeIds.map(String).includes(id)) reasons.push('not enrolled in this cohort');
    if (!['published', 'completed'].includes(c.status)) reasons.push('the cohort is not running or completed');
    if (p.status === 'withdrawn') reasons.push('withdrawn');
    if (!c.competencies.length) reasons.push('the cohort has no competencies');
    const mine = results.filter(r => String(r.personId) === id);
    const missing = c.competencies.filter(code => !mine.some(r => r.competencyCode === code && r.status === 'signed' && r.outcome === 'competent'));
    if (missing.length) reasons.push(`not yet signed off Competent in ${missing.join(', ')}`);
    if (mine.some(r => r.amendments?.some(a => a.status === 'pending'))) reasons.push('a result amendment is waiting for approval');
    const a = att[id];
    if (a && a.rate !== null && a.rate < MIN_ATTENDANCE) reasons.push(`attendance ${a.rate}% is below ${MIN_ATTENDANCE}%`);
    const cert = certs.find(x => String(x.personId) === id) || null;
    if (cert) reasons.push(cert.status === 'issued' ? `certificate ${cert.number} already issued` : 'a certificate is already waiting for approval');
    out[id] = { personId: id, name: p.name, code: p.code, eligible: !reasons.length, reasons, attendanceRate: a?.rate ?? null, certificate: cert };
  }
  return out;
}

router.get('/cohorts/:id/eligibility', ...view, wrap(async (req, res) => {
  const c = await Cohort.findById(req.params.id).lean().catch(() => null);
  if (!c) return fail(res, 404, 'Cohort not found');
  const e = await eligibility(c);
  res.json({ trainees: Object.values(e).sort((a, b) => a.name.localeCompare(b.name)), minAttendance: MIN_ATTENDANCE, canManage: canManage(req.user), canVerify: canVerify(req.user) });
}));

router.post('/certificates', ...edit, auditLog('CDR_CERTIFICATE_REQUESTED', 'CdrCertificate'), wrap(async (req, res) => {
  const c = await Cohort.findById(req.body?.cohortId).lean().catch(() => null);
  if (!c) return fail(res, 404, 'Cohort not found');
  const want = (Array.isArray(req.body?.personIds) ? req.body.personIds : []).map(String).slice(0, 500);
  if (!want.length) return fail(res, 422, 'Choose at least one trainee');
  const e = await eligibility(c, want);
  const [programme, school, comps] = await Promise.all([
    Programme.findById(c.programmeId, { name: 1, trade: 1, level: 1 }).lean(),
    School.findById(c.schoolId, { name: 1 }).lean(),
    Competency.find({ code: { $in: c.competencies } }, { code: 1, title: 1 }).lean(),
  ]);
  const created = [], skipped = [];
  for (const id of want) {
    const x = e[id];
    if (!x) { skipped.push({ personId: id, name: '', reasons: ['not found'] }); continue; }
    if (!x.eligible) { skipped.push({ personId: id, name: x.name, reasons: x.reasons }); continue; }
    created.push(await Certificate.create({
      personId: id, cohortId: c._id, holderName: x.name, personCode: x.code,
      programmeName: programme?.name || '', tradeCode: c.tradeCode, trade: programme?.trade || '', level: programme?.level || '',
      schoolName: school?.name || '', cohortCode: c.code, curriculumVersion: c.curriculumVersion,
      competencies: c.competencies.map(code => ({ code, title: comps.find(k => k.code === code)?.title || '' })),
      attendanceRate: x.attendanceRate, requestedBy: me(req),
      history: [{ status: 'requested', by: who(req), note: 'Eligibility checked' }],
    }));
  }
  res.locals.auditEntityId = `${c.code}: ${created.length} requested`;
  res.status(created.length ? 201 : 422).json({ created: created.length, skipped, ...(created.length ? {} : { error: 'Nobody selected is eligible yet' }) });
}));

const certRow = c => ({ _id: c._id, number: c.number || null, status: c.status, holderName: c.holderName, personCode: c.personCode, programmeName: c.programmeName,
  tradeCode: c.tradeCode, schoolName: c.schoolName, cohortCode: c.cohortCode, cohortId: c.cohortId, personId: c.personId,
  requestedBy: c.requestedBy, decidedBy: c.decidedBy, issuedAt: c.issuedAt, createdAt: c.createdAt });

router.get('/certificates', ...view, wrap(async (req, res) => {
  const q = {};
  if (CERT_STATUSES.includes(req.query.status)) q.status = req.query.status;
  if (req.query.cohortId) q.cohortId = req.query.cohortId;
  if (req.query.personId) q.personId = req.query.personId;
  const t = str(req.query.q, 80);
  if (t) { const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); q.$or = [{ holderName: re }, { number: re }, { personCode: re }]; }
  const rows = await Certificate.find(q).sort({ createdAt: -1 }).limit(1000).lean();
  const counts = Object.fromEntries((await Certificate.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }])).map(x => [x._id, x.n]));
  res.json({ certificates: rows.map(certRow), counts, canManage: canManage(req.user), canVerify: canVerify(req.user), me: String(req.user._id) });
}));

router.get('/certificates/:id', ...view, wrap(async (req, res) => {
  const c = await Certificate.findById(req.params.id).lean().catch(() => null);
  if (!c) return fail(res, 404, 'Certificate not found');
  // The check code is only shown once the certificate is issued.
  const { checkCode: _omit, ...rest } = c;
  res.json({ certificate: { ...rest, verifyRef: c.status === 'issued' || c.status === 'revoked' ? verifyRef(c) : null },
    canManage: canManage(req.user), canVerify: canVerify(req.user), me: String(req.user._id) });
}));

router.post('/certificates/:id/decide', ...view, requireVerify, auditLog('CDR_CERTIFICATE_DECIDED', 'CdrCertificate'), wrap(async (req, res) => {
  const c = await byId(Certificate, req.params.id);
  if (!c) return fail(res, 404, 'Certificate not found');
  if (c.status !== 'requested') return fail(res, 409, `This certificate is already ${c.status}`);
  if (String(c.requestedBy?.id) === String(req.user._id)) return fail(res, 403, 'You requested this certificate, so another approver must decide it');
  const decision = req.body?.decision, note = str(req.body?.note, 500);
  if (!['approved', 'rejected'].includes(decision)) return fail(res, 422, 'Decision must be approved or rejected');
  if (decision === 'rejected' && !note) return fail(res, 422, 'Give a reason for rejecting');
  if (decision === 'approved') {
    // Check again: results may have been amended since the request.
    const cohort = await Cohort.findById(c.cohortId).lean();
    const e = (await eligibility(cohort, [c.personId]))[String(c.personId)];
    const reasons = (e?.reasons || []).filter(r => !/already waiting for approval/.test(r));
    if (reasons.length) return fail(res, 409, `No longer eligible: ${reasons.join('; ')}`, { reasons });
    const yy = String(new Date().getFullYear()).slice(-2);
    c.number = `BCTM-${yy}-${String(await nextSeq(`CERT-${yy}`)).padStart(6, '0')}`;
    c.checkCode = checkCode();
    c.issuedAt = new Date();
    c.status = 'issued';
  } else c.status = 'rejected';
  c.decidedBy = me(req);
  c.decisionNote = note;
  c.history.push({ status: c.status, by: who(req), note });
  await c.save();
  res.locals.auditEntityId = c.number || `${c.personCode} ${c.cohortCode}`;
  const { checkCode: code, ...rest } = c.toObject();
  res.json({ certificate: { ...rest, verifyRef: c.status === 'issued' ? `${c.number}-${code}` : null } });
}));

router.post('/certificates/:id/revoke', ...view, requireVerify, auditLog('CDR_CERTIFICATE_REVOKED', 'CdrCertificate'), wrap(async (req, res) => {
  const c = await byId(Certificate, req.params.id);
  if (!c) return fail(res, 404, 'Certificate not found');
  if (c.status !== 'issued') return fail(res, 409, 'Only an issued certificate can be revoked');
  const reason = str(req.body?.reason, 500);
  if (reason.length < 5) return fail(res, 422, 'Give a reason for revoking');
  c.status = 'revoked';
  c.revokedBy = me(req);
  c.revokeReason = reason;
  c.history.push({ status: 'revoked', by: who(req), note: reason });
  await c.save();
  res.locals.auditEntityId = c.number;
  const { checkCode: code, ...rest } = c.toObject();
  res.json({ certificate: { ...rest, verifyRef: `${c.number}-${code}` } });
}));

// ── Skills passport share link ───────────────────────────────────────────────
const passportView = p => {
  const x = p.passport || {};
  return { active: !!x.tokenHash && !x.revokedAt, createdAt: x.createdAt || null, createdBy: x.createdBy || '', detail: !!x.detail,
    detailConsent: x.detailConsent || null, revokedAt: x.revokedAt || null, revokedBy: x.revokedBy || '' };
};
async function trainee(req, res) {
  const p = await byId(Person, req.params.id);
  if (!p || p.kind !== 'trainee') { fail(res, 404, 'Trainee not found'); return null; }
  return p;
}

router.get('/people/:id/passport', ...view, wrap(async (req, res) => {
  const p = await trainee(req, res); if (!p) return;
  res.json({ passport: passportView(p) });
}));

router.post('/people/:id/passport', ...edit, auditLog('CDR_PASSPORT_LINK_CREATED', 'CdrPerson'), wrap(async (req, res) => {
  const p = await trainee(req, res); if (!p) return;
  if (!p.consent?.given) return fail(res, 422, "Record the trainee's consent first");
  const token = crypto.randomBytes(24).toString('base64url');
  p.set('passport.tokenHash', hash(token));
  p.set('passport.createdAt', new Date());
  p.set('passport.createdBy', who(req));
  p.set('passport.revokedAt', undefined);
  p.set('passport.revokedBy', undefined);
  p.history.push({ status: p.status, by: who(req), note: 'Skills passport link created (any earlier link stops working)' });
  await p.save();
  res.locals.auditEntityId = p.code;
  res.status(201).json({ token, passport: passportView(p) });
}));

router.post('/people/:id/passport/revoke', ...edit, auditLog('CDR_PASSPORT_LINK_REVOKED', 'CdrPerson'), wrap(async (req, res) => {
  const p = await trainee(req, res); if (!p) return;
  if (!p.passport?.tokenHash || p.passport.revokedAt) return fail(res, 409, 'There is no active passport link');
  p.set('passport.revokedAt', new Date());
  p.set('passport.revokedBy', who(req));
  p.history.push({ status: p.status, by: who(req), note: 'Skills passport link revoked' });
  await p.save();
  res.locals.auditEntityId = p.code;
  res.json({ passport: passportView(p) });
}));

router.patch('/people/:id/passport', ...edit, auditLog('CDR_PASSPORT_DETAIL', 'CdrPerson'), wrap(async (req, res) => {
  const p = await trainee(req, res); if (!p) return;
  const detail = !!req.body?.detail;
  p.set('passport.detail', detail);
  p.set('passport.detailConsent', detail ? { at: new Date(), by: who(req) } : undefined);
  p.history.push({ status: p.status, by: who(req), note: detail ? 'Trainee agreed to show competencies and training history on the passport' : 'Passport detail turned off' });
  await p.save();
  res.locals.auditEntityId = p.code;
  res.json({ passport: passportView(p) });
}));

module.exports = router;
module.exports.hashToken = hash;

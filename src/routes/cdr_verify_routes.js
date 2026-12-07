'use strict';
// ── PUBLIC VERIFICATION (no sign-in): certificates and skills passports ──────
// Mount at: app.use('/api/public/verify', require('./routes/cdr_verify_routes'));  (before /api/public)
//
// GET /certificate/:ref   ref = certificate number + check code, e.g. BCTM-26-004829-K7Q2XF
//                         (the QR on the certificate holds this). Number alone is not enough,
//                         so certificates cannot be listed by guessing numbers.
// GET /passport/:token    a trainee's skills passport via their share link
//
// Only what an employer needs is returned: holder name, trade, school, dates and
// status. Contact details, ID numbers and scores are never public.

const router = require('express').Router();
const { Certificate, Person, Result, Cohort, Competency, Programme, School } = require('../models/Cdr');
const { publicReadLimiter } = require('../middleware/rateLimiter');
const { hashToken } = require('./cdr_certificate_routes');

const wrap = fn => async (req, res) => { try { await fn(req, res); } catch { res.status(500).json({ error: 'Something went wrong' }); } };
const publicCert = c => ({
  number: c.number, verifyRef: `${c.number}-${c.checkCode}`, holderName: c.holderName, programmeName: c.programmeName, trade: c.trade, level: c.level,
  schoolName: c.schoolName, issuedAt: c.issuedAt, status: c.status === 'issued' ? 'valid' : 'revoked',
  revokedAt: c.status === 'revoked' ? c.revokedBy?.at : undefined,
});

router.get('/certificate/:ref', publicReadLimiter, wrap(async (req, res) => {
  const m = String(req.params.ref || '').toUpperCase().trim().match(/^(BCTM-\d{2}-\d{6})-([A-Z0-9]{6})$/);
  if (!m) return res.status(404).json({ error: 'No certificate matches that number and check code' });
  const c = await Certificate.findOne({ number: m[1], checkCode: m[2], status: { $in: ['issued', 'revoked'] } }).lean();
  if (!c) return res.status(404).json({ error: 'No certificate matches that number and check code' });
  res.set('Cache-Control', 'no-store');
  res.json({ certificate: { ...publicCert(c), competencies: c.competencies.length } });
}));

router.get('/passport/:token', publicReadLimiter, wrap(async (req, res) => {
  const token = String(req.params.token || '');
  if (token.length < 20 || token.length > 100) return res.status(404).json({ error: 'This passport link is not valid' });
  const p = await Person.findOne({ 'passport.tokenHash': hashToken(token), kind: 'trainee' }).lean();
  if (!p || p.passport?.revokedAt) return res.status(404).json({ error: 'This passport link is not valid or has been withdrawn' });
  const [certs, results] = await Promise.all([
    Certificate.find({ personId: p._id, status: { $in: ['issued', 'revoked'] } }).sort({ issuedAt: -1 }).lean(),
    Result.find({ personId: p._id, status: 'signed', outcome: 'competent' }, { competencyCode: 1 }).lean(),
  ]);
  const codes = [...new Set(results.map(r => r.competencyCode))];
  const out = {
    name: p.name, code: p.code, asOf: new Date().toISOString(),
    certificates: certs.map(publicCert), competenciesVerified: codes.length, detail: !!p.passport.detail,
  };
  if (p.passport.detail) {
    const [comps, cohorts] = await Promise.all([
      Competency.find({ code: { $in: codes } }, { code: 1, title: 1 }).sort({ code: 1 }).lean(),
      Cohort.find({ traineeIds: p._id, status: { $in: ['published', 'completed'] } }, { programmeId: 1, schoolId: 1, startDate: 1, endDate: 1, status: 1 }).sort({ startDate: -1 }).lean(),
    ]);
    const [progs, schools] = await Promise.all([
      Programme.find({ _id: { $in: cohorts.map(c => c.programmeId) } }, { name: 1 }).lean(),
      School.find({ _id: { $in: cohorts.map(c => c.schoolId) } }, { name: 1, state: 1 }).lean(),
    ]);
    out.competencies = comps.map(c => ({ code: c.code, title: c.title }));
    out.training = cohorts.map(c => {
      const s = schools.find(x => String(x._id) === String(c.schoolId));
      return { programme: progs.find(x => String(x._id) === String(c.programmeId))?.name || '', school: s?.name || '', state: s?.state || '',
        year: (c.startDate || c.endDate) ? new Date(c.startDate || c.endDate).getFullYear() : null, status: c.status === 'completed' ? 'completed' : 'in training' };
    });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ passport: out });
}));

module.exports = router;

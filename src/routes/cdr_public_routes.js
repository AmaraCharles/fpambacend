'use strict';
// ── TRAINING SCHOOL PORTAL (no sign-in) ───────────────────────────────────────
// Mount at: app.use('/api/public/schools', require('./routes/cdr_public_routes'));
//
// GET    /meta                                   states and published trades for the form
// POST   /applications                           start an application → { token } (keep it: it's the continue link)
// GET    /applications/:token                    the application and its status
// PUT    /applications/:token                    save a draft (any of the seven sections)
// POST   /applications/:token/documents          upload a document (multipart "file", kind)
// DELETE /applications/:token/documents/:fileId
// POST   /applications/:token/submit             { declarationName } → pending FPAM verification
//
// Schools apply without an account: the private token in their continue link
// is the only key (only its SHA-256 hash is stored). FPAM staff verify on the
// dashboard. Drafts and rejected applications can be edited; submitted ones can't.

const crypto = require('crypto');
const router = require('express').Router();
const { School, Programme } = require('../models/Cdr');
const { STATES, registryId } = require('../utils/cdr');
const { schoolFields, missingForSubmit } = require('../services/cdrService');
const { publicReadLimiter, publicReportLimiter, publicPhotoLimiter } = require('../middleware/rateLimiter');
const { evidenceUploader } = require('../middleware/upload');
const { scanUploads } = require('../middleware/fileScan');
const photoSvc = require('../services/photoService');
const notify = require('../services/notify');

const hash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const EDITABLE = ['draft', 'rejected'];
const MAX_DOCS = 15;

async function findByToken(token) {
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(String(token || ''))) return null;
  return School.findOne({ portalTokenHash: hash(token), source: 'portal' });
}
const view = s => ({
  code: s.code || null, status: s.status, name: s.name, ownership: s.ownership, institutionType: s.institutionType,
  accreditationBody: s.accreditationBody, accreditationNumber: s.accreditationNumber, yearEstablished: s.yearEstablished,
  state: s.state, lga: s.lga, address: s.address, location: s.location, buildingType: s.buildingType, workshopCount: s.workshopCount,
  powerSource: s.powerSource, waterAccess: s.waterAccess, accessibility: s.accessibility, condition: s.condition,
  traineeCapacity: s.traineeCapacity, trainerCount: s.trainerCount, trades: s.trades, contact: s.contact,
  documents: (s.documents || []).map(d => ({ fileId: d.fileId, name: d.name, kind: d.kind, size: d.size })),
  declaration: s.declaration || null,
  // Only the outcome note is shared with the applicant.
  decisionNote: ['rejected', 'verified'].includes(s.status) ? s.verification?.note || '' : '',
  missing: missingForSubmit(s), editable: EDITABLE.includes(s.status), updatedAt: s.updatedAt,
});
const wrap = fn => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { res.status(err.name === 'ValidationError' ? 422 : 500).json({ error: err.message }); }
};

router.get('/meta', publicReadLimiter, wrap(async (_req, res) => {
  const trades = await Programme.find({ status: 'published' }, { tradeCode: 1, name: 1, level: 1 }).sort({ name: 1 }).lean();
  res.json({ states: STATES, trades: trades.map(t => ({ code: t.tradeCode, name: t.level ? `${t.name} (${t.level})` : t.name })) });
}));

router.post('/applications', publicReportLimiter, wrap(async (req, res) => {
  if (req.body?.website) return res.status(201).json({ token: crypto.randomBytes(24).toString('base64url') });   // honeypot
  const token = crypto.randomBytes(24).toString('base64url');
  await School.create({
    ...schoolFields({ name: req.body?.name }), source: 'portal', status: 'draft', portalTokenHash: hash(token),
    history: [{ status: 'draft', by: 'School portal', note: 'Application started' }],
  });
  res.status(201).json({ token });
}));

router.get('/applications/:token', publicReadLimiter, wrap(async (req, res) => {
  const s = await findByToken(req.params.token);
  if (!s) return res.status(404).json({ error: 'Application not found. Check your continue link.' });
  res.json({ application: view(s) });
}));

router.put('/applications/:token', publicPhotoLimiter, wrap(async (req, res) => {
  const s = await findByToken(req.params.token);
  if (!s) return res.status(404).json({ error: 'Application not found. Check your continue link.' });
  if (!EDITABLE.includes(s.status)) return res.status(409).json({ error: 'This application has been submitted and can no longer be changed' });
  s.set(schoolFields(req.body || {}));
  await s.save();
  res.json({ application: view(s) });
}));

router.post('/applications/:token/documents', publicPhotoLimiter, evidenceUploader.single('file'), scanUploads, wrap(async (req, res) => {
  const s = await findByToken(req.params.token);
  if (!s) return res.status(404).json({ error: 'Application not found. Check your continue link.' });
  if (!EDITABLE.includes(s.status)) return res.status(409).json({ error: 'This application has been submitted and can no longer be changed' });
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  if (s.documents.length >= MAX_DOCS) return res.status(422).json({ error: `Up to ${MAX_DOCS} documents per application` });
  const kind = ['site_plan', 'accreditation', 'ownership', 'photo', 'other'].includes(req.body?.kind) ? req.body.kind : 'other';
  const stored = await photoSvc.storeGenericFile(req.file, `cdr-school-${s._id}`, 'school-portal');
  s.documents.push({ fileId: stored.fileId, name: req.file.originalname, kind, mimeType: req.file.mimetype, size: req.file.size });
  await s.save();
  res.status(201).json({ application: view(s) });
}));

router.delete('/applications/:token/documents/:fileId', publicPhotoLimiter, wrap(async (req, res) => {
  const s = await findByToken(req.params.token);
  if (!s) return res.status(404).json({ error: 'Application not found. Check your continue link.' });
  if (!EDITABLE.includes(s.status)) return res.status(409).json({ error: 'This application has been submitted and can no longer be changed' });
  const doc = s.documents.find(d => String(d.fileId) === req.params.fileId);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  s.documents.pull(doc._id);
  await s.save();
  res.json({ application: view(s) });
}));

router.post('/applications/:token/submit', publicReportLimiter, wrap(async (req, res) => {
  const s = await findByToken(req.params.token);
  if (!s) return res.status(404).json({ error: 'Application not found. Check your continue link.' });
  if (!EDITABLE.includes(s.status)) return res.status(409).json({ error: 'This application has already been submitted' });
  const missing = missingForSubmit(s);
  if (missing.length) return res.status(422).json({ error: `Complete these before submitting: ${missing.join(', ')}`, missing });
  const declarationName = String(req.body?.declarationName || '').trim().slice(0, 120);
  if (!declarationName) return res.status(422).json({ error: 'Type your full name to confirm the declaration' });
  if (!s.code) s.code = await registryId('SCH', s.state);
  s.declaration = { name: declarationName, at: new Date() };
  s.status = 'pending';
  s.history.push({ status: 'pending', by: `School portal (${declarationName})`, note: 'Submitted for verification' });
  await s.save();
  notify.schoolSubmitted(s);
  res.json({ application: view(s) });
}));

module.exports = router;

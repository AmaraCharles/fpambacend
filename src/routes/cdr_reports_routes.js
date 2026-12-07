'use strict';
// ── TRAINING REGISTRY, PHASE 4: outcomes, skills gaps, skills map, reports ───
// Mounted at /api/cdr next to cdr_routes.js (same access rules).
//
// GET  /outcomes?from=&to=               graduate outcome KPIs + funnel by zone
// GET  /followups/due?all=1              graduates due a follow-up (phone only for registry managers)
// GET  /followups?personId=              follow-up history
// POST /followups                        record a follow-up { personId, round, channel, status, inTrade, monthlyIncome, employer, state, note, contactedAt }
// GET|POST /demand · PATCH|DELETE /demand/:id    skills demand entries (trade, state, workers needed, source)
// GET  /gaps                             skills gaps ranked (demand − supply)
// GET  /map?trade=&status=               national skills map layers
// GET  /reports/catalogue                report types, KPI definitions, latest of each
// GET  /reports?reportKey=               generated reports
// POST /reports { reportKey, from, to, label }   generate a draft (figures frozen at this point)
// GET  /reports/:id
// POST /reports/:id/submit               draft → review
// POST /reports/:id/decide { decision: approved|returned, note }   by an approver who neither generated nor submitted it
// DELETE /reports/:id                    drafts only
//
// Report approvers: System Admin, a Sub-Head/Supervisor in Building Training &
// Maintenance, or a Sub-Head/Supervisor in Monitoring & Evaluation (the KPI owner).

const router = require('express').Router();
const { FollowUp, SkillDemand, Report, Person, Certificate, Programme, FOLLOWUP_STATUSES } = require('../models/Cdr');
const { STATES } = require('../utils/cdr');
const { auditLog } = require('../middleware/auditMiddleware');
const svc = require('../services/cdrReports');
const { canManage, canVerify, view, edit, wrap, str, who, byId } = require('./cdr_routes');

const fail = (res, code, error, extra) => res.status(code).json({ error, ...extra });
const me = req => ({ id: req.user._id, name: who(req), at: new Date() });
const date = v => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d : null; };
const period = q => {
  const from = date(q.from), to = date(q.to);
  if (to) to.setUTCHours(23, 59, 59, 999);
  return { from, to };
};
const canApproveReport = u => canVerify(u) || (['Sub-Head', 'Supervisor'].includes(u.role) && u.division === 'Monitoring & Evaluation');

// ── Graduate outcomes & follow-up ────────────────────────────────────────────
router.get('/outcomes', ...view, wrap(async (req, res) => {
  const p = period(req.query);
  const [o, funnel] = await Promise.all([svc.outcomes(p), svc.funnelByZone(p)]);
  res.json({ ...o, funnel, canManage: canManage(req.user) });
}));

router.get('/followups/due', ...view, wrap(async (req, res) => {
  const certs = await Certificate.find({ status: 'issued' }, { personId: 1, number: 1, programmeName: 1, issuedAt: 1 }).sort({ issuedAt: 1 }).lean();
  const byPerson = {};
  for (const c of certs) byPerson[String(c.personId)] = c;           // latest certificate per graduate
  const ids = Object.keys(byPerson);
  const full = canManage(req.user);
  const [people, fus] = await Promise.all([
    Person.find({ _id: { $in: ids } }, { name: 1, code: 1, state: 1, ...(full ? { phone: 1, email: 1 } : {}) }).lean(),
    FollowUp.find({ personId: { $in: ids } }).sort({ contactedAt: -1 }).lean(),
  ]);
  const now = Date.now();
  const rows = people.map(p => {
    const c = byPerson[String(p._id)], mine = fus.filter(f => String(f.personId) === String(p._id));
    const dueAt = new Date(new Date(c.issuedAt).getTime() + 182 * 86400000);
    const done6 = mine.some(f => f.round === '6m' && f.status !== 'unreachable');
    return { personId: p._id, name: p.name, code: p.code, state: p.state, phone: full ? p.phone : undefined, email: full ? p.email : undefined,
      certificate: c.number, programme: c.programmeName, issuedAt: c.issuedAt, dueAt, due: !done6 && dueAt.getTime() <= now,
      last: mine[0] ? { status: mine[0].status, round: mine[0].round, channel: mine[0].channel, contactedAt: mine[0].contactedAt } : null, followUps: mine.length };
  }).filter(r => req.query.all === '1' || r.due).sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  res.json({ graduates: rows, canManage: full });
}));

router.get('/followups', ...view, wrap(async (req, res) => {
  const q = req.query.personId ? { personId: req.query.personId } : {};
  const rows = await FollowUp.find(q).sort({ contactedAt: -1 }).limit(500).lean();
  const full = canManage(req.user);
  res.json({ followUps: rows.map(f => (full ? f : { ...f, employer: undefined, note: undefined })) });
}));

router.post('/followups', ...edit, auditLog('CDR_FOLLOWUP_RECORDED', 'CdrPerson'), wrap(async (req, res) => {
  const b = req.body || {};
  const p = await byId(Person, b.personId);
  if (!p || p.kind !== 'trainee') return fail(res, 404, 'Graduate not found');
  const cert = await Certificate.findOne({ personId: p._id, status: 'issued' }).sort({ issuedAt: -1 }).lean();
  if (!cert) return fail(res, 422, 'Follow-up is for graduates with an issued certificate');
  if (!FOLLOWUP_STATUSES.includes(b.status)) return fail(res, 422, 'Choose the outcome');
  if (!['sms', 'call_centre', 'employer_survey', 'in_person'].includes(b.channel)) return fail(res, 422, 'Choose how the graduate was contacted');
  const working = ['employed', 'self_employed'].includes(b.status);
  const income = b.monthlyIncome === '' || b.monthlyIncome == null ? undefined : Number(b.monthlyIncome);
  if (income !== undefined && (!Number.isFinite(income) || income < 0)) return fail(res, 422, 'Income must be a positive amount in naira');
  const f = await FollowUp.create({
    personId: p._id, certificateId: cert._id, round: ['3m', '6m', '12m'].includes(b.round) ? b.round : '6m', channel: b.channel, status: b.status,
    inTrade: working && typeof b.inTrade === 'boolean' ? b.inTrade : null, monthlyIncome: working ? income : undefined,
    employer: working ? str(b.employer, 160) : '', state: STATES.includes(b.state) ? b.state : '', note: str(b.note, 500),
    recordedBy: { id: req.user._id, name: who(req) }, contactedAt: date(b.contactedAt) || new Date(),
  });
  res.locals.auditEntityId = p.code;
  res.status(201).json({ followUp: f });
}));

// ── Skills demand & gaps ─────────────────────────────────────────────────────
function demandFields(b) {
  const out = {};
  if (b.trade !== undefined) out.trade = str(b.trade, 80);
  if (b.tradeCode !== undefined) out.tradeCode = str(b.tradeCode, 20).toUpperCase();
  if (b.state !== undefined) out.state = b.state === 'National' || STATES.includes(b.state) ? b.state : 'National';
  if (b.workersNeeded !== undefined) out.workersNeeded = Math.max(0, Math.round(Number(b.workersNeeded) || 0));
  if (b.level !== undefined) out.level = ['High', 'Medium', 'Low'].includes(b.level) ? b.level : 'Medium';
  for (const [k, max] of [['source', 160], ['period', 40], ['note', 500]]) if (b[k] !== undefined) out[k] = str(b[k], max);
  return out;
}
router.get('/demand', ...view, wrap(async (_req, res) => {
  res.json({ demand: await SkillDemand.find().sort({ updatedAt: -1 }).lean() });
}));
router.post('/demand', ...edit, auditLog('CDR_DEMAND_ADDED', 'CdrSkillDemand'), wrap(async (req, res) => {
  const f = demandFields(req.body || {});
  if (f.tradeCode && !f.trade) f.trade = (await Programme.findOne({ tradeCode: f.tradeCode }, { trade: 1 }).lean())?.trade || '';
  if (!f.trade) return fail(res, 422, 'Name the trade');
  if (!f.workersNeeded) return fail(res, 422, 'Give the number of workers needed');
  const d = await SkillDemand.create({ ...f, createdBy: { id: req.user._id, name: who(req) } });
  res.status(201).json({ demand: d });
}));
router.patch('/demand/:id', ...edit, wrap(async (req, res) => {
  const d = await byId(SkillDemand, req.params.id);
  if (!d) return fail(res, 404, 'Entry not found');
  d.set(demandFields(req.body || {}));
  await d.save();
  res.json({ demand: d });
}));
router.delete('/demand/:id', ...edit, auditLog('CDR_DEMAND_REMOVED', 'CdrSkillDemand'), wrap(async (req, res) => {
  const d = await byId(SkillDemand, req.params.id);
  if (!d) return fail(res, 404, 'Entry not found');
  await d.deleteOne();
  res.json({ ok: true });
}));
router.get('/gaps', ...view, wrap(async (req, res) => {
  res.json({ gaps: await svc.skillsGaps(), canManage: canManage(req.user) });
}));

// ── National skills map ──────────────────────────────────────────────────────
router.get('/map', ...view, wrap(async (req, res) => {
  const status = ['verified', 'pending', 'all'].includes(req.query.status) ? req.query.status : 'verified';
  res.json(await svc.skillsMap({ trade: str(req.query.trade, 20).toUpperCase(), status }));
}));

// ── Reports: catalogue, generate, review, approve ────────────────────────────
const reportRow = r => ({ _id: r._id, reportKey: r.reportKey, title: r.title, period: r.period, status: r.status, definitionVersion: r.definitionVersion,
  generatedBy: r.generatedBy, submittedBy: r.submittedBy, approvedBy: r.approvedBy, createdAt: r.createdAt, updatedAt: r.updatedAt });

router.get('/reports/catalogue', ...view, wrap(async (req, res) => {
  const latest = await Report.aggregate([{ $sort: { createdAt: -1 } }, { $group: { _id: '$reportKey', doc: { $first: '$$ROOT' } } }]);
  const counts = Object.fromEntries((await Report.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }])).map(x => [x._id, x.n]));
  res.json({
    reports: svc.REPORTS.map(r => ({ ...r, latest: (l => (l ? reportRow(l.doc) : null))(latest.find(x => x._id === r.key)) })),
    definitions: Object.entries(svc.DEFINITIONS).map(([key, d]) => ({ key, ...d, owner: svc.OWNER, refresh: 'Daily', version: svc.DEFINITIONS_VERSION })),
    counts, canManage: canManage(req.user), canApprove: canApproveReport(req.user),
  });
}));

router.get('/reports', ...view, wrap(async (req, res) => {
  const q = {};
  if (req.query.reportKey) q.reportKey = str(req.query.reportKey, 40);
  if (['draft', 'review', 'approved'].includes(req.query.status)) q.status = req.query.status;
  const rows = await Report.find(q, { data: 0 }).sort({ createdAt: -1 }).limit(200).lean();
  res.json({ reports: rows.map(reportRow) });
}));

router.post('/reports', ...edit, auditLog('CDR_REPORT_GENERATED', 'CdrReport'), wrap(async (req, res) => {
  const b = req.body || {};
  const p = period(b);
  if (p.from && p.to && p.to < p.from) return fail(res, 422, 'The period ends before it starts');
  const g = await svc.generate(str(b.reportKey, 40), p);
  if (!g) return fail(res, 422, 'Unknown report');
  const label = str(b.label, 40) || [p.from && p.from.toISOString().slice(0, 10), p.to && p.to.toISOString().slice(0, 10)].filter(Boolean).join(' to ') || 'All time';
  const r = await Report.create({
    reportKey: g.key, title: g.title, definitionVersion: svc.DEFINITIONS_VERSION, period: { ...p, label }, data: g.data, status: 'draft',
    generatedBy: me(req), history: [{ status: 'draft', by: who(req), note: `Generated for ${label}` }],
  });
  res.locals.auditEntityId = `${g.title} · ${label}`;
  res.status(201).json({ report: r });
}));

router.get('/reports/:id', ...view, wrap(async (req, res) => {
  const r = await Report.findById(req.params.id).lean().catch(() => null);
  if (!r) return fail(res, 404, 'Report not found');
  res.json({ report: r, canManage: canManage(req.user), canApprove: canApproveReport(req.user), me: String(req.user._id) });
}));

router.post('/reports/:id/submit', ...edit, auditLog('CDR_REPORT_SUBMITTED', 'CdrReport'), wrap(async (req, res) => {
  const r = await byId(Report, req.params.id);
  if (!r) return fail(res, 404, 'Report not found');
  if (r.status !== 'draft') return fail(res, 409, `This report is already in ${r.status}`);
  r.status = 'review';
  r.submittedBy = me(req);
  r.history.push({ status: 'review', by: who(req), note: str(req.body?.note, 300) });
  await r.save();
  res.locals.auditEntityId = `${r.title} · ${r.period?.label}`;
  res.json({ report: r });
}));

router.post('/reports/:id/decide', ...view, auditLog('CDR_REPORT_DECIDED', 'CdrReport'), wrap(async (req, res) => {
  if (!canApproveReport(req.user)) return fail(res, 403, 'Only a Sub-Head or Supervisor in Building Training & Maintenance or Monitoring & Evaluation, or a System Admin, can approve reports');
  const r = await byId(Report, req.params.id);
  if (!r) return fail(res, 404, 'Report not found');
  if (r.status !== 'review') return fail(res, 409, 'Only a report in review can be approved or returned');
  const mine = [r.generatedBy?.id, r.submittedBy?.id].some(id => id && String(id) === String(req.user._id));
  if (mine) return fail(res, 403, 'You generated or submitted this report, so someone else must approve it');
  const decision = req.body?.decision, note = str(req.body?.note, 500);
  if (!['approved', 'returned'].includes(decision)) return fail(res, 422, 'Decision must be approved or returned');
  if (decision === 'returned' && !note) return fail(res, 422, 'Say what needs changing');
  if (decision === 'approved') { r.status = 'approved'; r.approvedBy = me(req); } else { r.status = 'draft'; r.submittedBy = undefined; }
  r.history.push({ status: decision, by: who(req), note });
  await r.save();
  res.locals.auditEntityId = `${r.title} · ${r.period?.label}`;
  res.json({ report: r });
}));

router.delete('/reports/:id', ...edit, wrap(async (req, res) => {
  const r = await byId(Report, req.params.id);
  if (!r) return fail(res, 404, 'Report not found');
  if (r.status !== 'draft') return fail(res, 409, 'Only drafts can be deleted; reports in review or approved are kept');
  await r.deleteOne();
  res.json({ ok: true });
}));

module.exports = router;

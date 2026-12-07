'use strict';
// Training registry, phase 4: governed KPI definitions, report generators,
// graduate outcomes, skills gaps and the national skills map.
//
// Every figure a report shows comes from DEFINITIONS, which carry an owner,
// refresh cycle and version, so the same number means the same thing in every
// report. A generated report freezes its figures (see cdr_reports_routes.js).
const { School, Person, Cohort, Session, Result, Certificate, FollowUp, SkillDemand, Programme } = require('../models/Cdr');
const { ZONES, zoneOf, STATES, STATE_CENTROIDS } = require('../utils/cdr');

const DEFINITIONS_VERSION = '1.0';
const OWNER = 'M&E Directorate';
const DEFINITIONS = {
  enrolments:        { label: 'Enrolments', unit: '', definition: 'Distinct trainees enrolled in cohorts that ran during the period' },
  completion_rate:   { label: 'Completion rate', unit: '%', definition: 'Certified trainees ÷ eligible enrolments (trainees in cohorts that ended in the period)' },
  attendance_rate:   { label: 'Attendance rate', unit: '%', definition: '(Present + late) ÷ (present + late + absent) over closed sessions in the period; excused sessions left out' },
  certificates:      { label: 'Certificates issued', unit: '', definition: 'Certificates approved in the period (later revocations shown separately)' },
  revoked:           { label: 'Certificates revoked', unit: '', definition: 'Certificates revoked in the period' },
  competent_rate:    { label: 'Competent rate', unit: '%', definition: 'Results signed off Competent ÷ all results signed off in the period' },
  amendments:        { label: 'Result amendments', unit: '', definition: 'Amendments requested in the period (approved / rejected / pending)' },
  verified_schools:  { label: 'Verified schools', unit: '', definition: 'Schools in verified status at the end of the period' },
  pending_schools:   { label: 'Awaiting verification', unit: '', definition: 'Schools submitted and not yet verified or rejected' },
  poor_facilities:   { label: 'Poor or critical facilities', unit: '', definition: 'Verified schools whose overall condition is Poor or Critical' },
  cohorts_below:     { label: 'Cohorts below target', unit: '', definition: 'Cohorts whose attendance rate in the period is below the 80% target' },
  employed_6m:       { label: 'Employed in 6 months', unit: '%', definition: 'Graduates in paid employment at the 6-month follow-up ÷ graduates reached' },
  self_employed_6m:  { label: 'Self-employed', unit: '%', definition: 'Graduates self-employed at the 6-month follow-up ÷ graduates reached' },
  median_income:     { label: 'Median monthly income', unit: '₦', definition: 'Median monthly income of employed or self-employed graduates who gave a figure' },
  in_trade:          { label: 'Working in their trade', unit: '%', definition: 'Employed or self-employed graduates working in the trade they trained for ÷ those who answered' },
  response_rate:     { label: 'Follow-up response rate', unit: '%', definition: 'Graduates reached ÷ graduates due a 6-month follow-up (certified 6+ months ago)' },
};
const kpi = (key, value, extra = {}) => ({ key, ...DEFINITIONS[key], value, owner: OWNER, refresh: 'Daily', version: DEFINITIONS_VERSION, ...extra });
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const inRange = (d, p) => d && (!p.from || d >= p.from) && (!p.to || d <= p.to);
const ZONE_NAMES = Object.keys(ZONES);

// Cohorts that overlap the period (or all, with no period).
async function cohortsIn(p, extra = {}) {
  const q = { status: { $in: ['published', 'completed'] }, ...extra };
  const all = await Cohort.find(q).lean();
  return all.filter(c => (!p.to || !c.startDate || c.startDate <= p.to) && (!p.from || !c.endDate || c.endDate >= p.from));
}

async function attendanceOver(cohortIds, p) {
  const match = { cohortId: { $in: cohortIds }, status: 'closed' };
  if (p.from || p.to) match.closedAt = { ...(p.from ? { $gte: p.from } : {}), ...(p.to ? { $lte: p.to } : {}) };
  const rows = await Session.aggregate([{ $match: match }, { $unwind: '$attendance' }, { $group: { _id: { c: '$cohortId', s: '$attendance.status' }, n: { $sum: 1 } } }]);
  const by = {};
  for (const r of rows) { const o = (by[String(r._id.c)] ||= { present: 0, late: 0, absent: 0, excused: 0 }); o[r._id.s] += r.n; }
  const rateOf = o => pct(o.present + o.late, o.present + o.late + o.absent);
  const tot = Object.values(by).reduce((a, o) => ({ present: a.present + o.present, late: a.late + o.late, absent: a.absent + o.absent, excused: a.excused + o.excused }), { present: 0, late: 0, absent: 0, excused: 0 });
  return { by, rateOf, total: rateOf(tot) };
}

// ── Graduate outcomes ───────────────────────────────────────────────────────
// Latest 6-month follow-up per graduate (falls back to the latest of any round).
async function outcomes(p = {}) {
  const fq = {};
  if (p.from || p.to) fq.contactedAt = { ...(p.from ? { $gte: p.from } : {}), ...(p.to ? { $lte: p.to } : {}) };
  const rows = await FollowUp.find(fq).sort({ contactedAt: -1 }).lean();
  const latest = {};
  for (const f of rows) { const k = String(f.personId); if (!latest[k] || (latest[k].round !== '6m' && f.round === '6m')) latest[k] = f; }
  const list = Object.values(latest);
  const reached = list.filter(f => f.status !== 'unreachable');
  const working = reached.filter(f => ['employed', 'self_employed'].includes(f.status));
  const incomes = working.map(f => f.monthlyIncome).filter(v => typeof v === 'number' && v > 0);
  const answeredTrade = working.filter(f => typeof f.inTrade === 'boolean');
  const sixMonthsAgo = new Date(Date.now() - 182 * 86400000);
  const due = await Certificate.distinct('personId', { status: 'issued', issuedAt: { $lte: sixMonthsAgo } });
  const reachedDue = new Set(reached.filter(f => f.round === '6m').map(f => String(f.personId)));
  const people = await Person.find({ _id: { $in: list.map(f => f.personId) } }, { state: 1 }).lean();
  const stateOf = Object.fromEntries(people.map(x => [String(x._id), x.state]));
  const zones = Object.fromEntries(ZONE_NAMES.map(z => [z, { zone: z, reached: 0, employed: 0, self_employed: 0 }]));
  for (const f of reached) { const z = zones[zoneOf(stateOf[String(f.personId)])]; if (!z) continue; z.reached++; if (f.status === 'employed') z.employed++; if (f.status === 'self_employed') z.self_employed++; }
  return {
    counts: { followedUp: list.length, reached: reached.length, due: due.length, dueReached: due.filter(id => reachedDue.has(String(id))).length },
    kpis: [
      kpi('employed_6m', pct(reached.filter(f => f.status === 'employed').length, reached.length)),
      kpi('self_employed_6m', pct(reached.filter(f => f.status === 'self_employed').length, reached.length)),
      kpi('median_income', median(incomes)),
      kpi('in_trade', pct(answeredTrade.filter(f => f.inTrade).length, answeredTrade.length)),
      kpi('response_rate', pct(due.filter(id => reachedDue.has(String(id))).length, due.length)),
    ],
    byStatus: ['employed', 'self_employed', 'further_training', 'unemployed', 'unreachable'].map(s => ({ status: s, n: list.filter(f => f.status === s).length })),
    byChannel: ['sms', 'call_centre', 'employer_survey', 'in_person'].map(c => ({ channel: c, n: list.filter(f => f.channel === c).length })),
    zones: Object.values(zones),
  };
}

// Funnel by zone: enrolled (distinct trainees in running/completed cohorts) and certified (issued).
async function funnelByZone(p = {}) {
  const cohorts = await cohortsIn(p);
  const enrolledIds = [...new Set(cohorts.flatMap(c => c.traineeIds.map(String)))];
  const cq = { status: { $in: ['issued', 'revoked'] } };
  if (p.from || p.to) cq.issuedAt = { ...(p.from ? { $gte: p.from } : {}), ...(p.to ? { $lte: p.to } : {}) };
  const certs = await Certificate.find(cq, { personId: 1, status: 1 }).lean();
  const people = await Person.find({ _id: { $in: [...enrolledIds, ...certs.map(c => String(c.personId))] } }, { state: 1 }).lean();
  const stateOf = Object.fromEntries(people.map(x => [String(x._id), x.state]));
  const zones = Object.fromEntries(ZONE_NAMES.map(z => [z, { zone: z, enrolled: 0, certified: 0 }]));
  for (const id of enrolledIds) { const z = zones[zoneOf(stateOf[id])]; if (z) z.enrolled++; }
  for (const c of certs.filter(x => x.status === 'issued')) { const z = zones[zoneOf(stateOf[String(c.personId)])]; if (z) z.certified++; }
  return Object.values(zones);
}

// ── Skills gaps ─────────────────────────────────────────────────────────────
// Supply = certified graduates (issued certificates) + trainees in running
// cohorts, for the trade (and state when the demand is for one state).
// Gap = workers needed − supply; intensity = gap ÷ workers needed.
const gapLevel = i => (i >= 0.6 ? 'High' : i >= 0.3 ? 'Medium' : 'Low');
async function skillsGaps() {
  const [demands, certs, running, programmes] = await Promise.all([
    SkillDemand.find().lean(),
    Certificate.find({ status: 'issued' }, { tradeCode: 1, trade: 1, personId: 1, cohortId: 1 }).lean(),
    Cohort.find({ status: 'published' }, { tradeCode: 1, traineeIds: 1, state: 1 }).lean(),
    Programme.find({}, { tradeCode: 1, trade: 1 }).lean(),
  ]);
  const tradeOfCode = Object.fromEntries(programmes.map(p => [p.tradeCode, p.trade]));
  const certPeople = await Person.find({ _id: { $in: certs.map(c => c.personId) } }, { state: 1 }).lean();
  const stateOf = Object.fromEntries(certPeople.map(x => [String(x._id), x.state]));
  const key = (trade) => String(trade || '').trim().toLowerCase();
  const supply = (trade, state) => {
    const k = key(trade);
    const c = certs.filter(x => key(x.trade || tradeOfCode[x.tradeCode]) === k && (state === 'National' || stateOf[String(x.personId)] === state)).length;
    const t = running.filter(x => key(tradeOfCode[x.tradeCode]) === k && (state === 'National' || x.state === state)).reduce((n, x) => n + x.traineeIds.length, 0);
    return { certified: c, inTraining: t };
  };
  // Combine demand entries for the same trade and state.
  const groups = {};
  for (const d of demands) {
    const trade = d.trade || tradeOfCode[d.tradeCode] || d.tradeCode;
    const g = (groups[`${key(trade)}|${d.state}`] ||= { trade, state: d.state, workersNeeded: 0, sources: new Set(), priority: 'Low', entries: 0 });
    g.workersNeeded += d.workersNeeded; g.entries++;
    if (d.source) g.sources.add(d.source);
    if (['High', 'Medium', 'Low'].indexOf(d.level) < ['High', 'Medium', 'Low'].indexOf(g.priority)) g.priority = d.level;
  }
  const rows = Object.values(groups).map(g => {
    const s = supply(g.trade, g.state);
    const have = s.certified + s.inTraining;
    const gap = Math.max(0, g.workersNeeded - have);
    const intensity = g.workersNeeded ? gap / g.workersNeeded : 0;
    return { trade: g.trade, state: g.state, workersNeeded: g.workersNeeded, certified: s.certified, inTraining: s.inTraining, gap, intensity: Math.round(intensity * 100) / 100, level: gapLevel(intensity), priority: g.priority, sources: [...g.sources] };
  });
  rows.sort((a, b) => b.gap - a.gap || b.intensity - a.intensity);
  return rows;
}

// ── National skills map ─────────────────────────────────────────────────────
async function skillsMap({ trade = '', status = 'verified' } = {}) {
  const sq = {};
  if (status && status !== 'all') sq.status = status;
  if (trade) sq.trades = trade;
  const [schools, running, certs, gaps] = await Promise.all([
    School.find(sq, { name: 1, code: 1, state: 1, lga: 1, location: 1, condition: 1, status: 1, trades: 1, traineeCapacity: 1, workshopCount: 1 }).lean(),
    Cohort.find({ status: 'published', ...(trade ? { tradeCode: trade } : {}) }, { tradeCode: 1, traineeIds: 1, state: 1 }).lean(),
    Certificate.find({ status: 'issued', ...(trade ? { tradeCode: trade } : {}) }, { personId: 1 }).lean(),
    skillsGaps(),
  ]);
  const people = await Person.find({ _id: { $in: certs.map(c => c.personId) } }, { state: 1 }).lean();
  const states = Object.fromEntries(STATES.map(s => [s, { state: s, center: STATE_CENTROIDS[s], zone: zoneOf(s), schools: 0, trainees: 0, skilled: 0, trades: new Set(), condition: { Good: 0, Fair: 0, Poor: 0, Critical: 0 }, demand: 0, gap: 0 }]));
  for (const s of schools) { const x = states[s.state]; if (!x) continue; x.schools++; if (x.condition[s.condition] !== undefined) x.condition[s.condition]++; }
  for (const c of running) { const x = states[c.state]; if (!x) continue; x.trainees += c.traineeIds.length; x.trades.add(c.tradeCode); }
  for (const p of people) { const x = states[p.state]; if (x) x.skilled++; }
  for (const g of gaps) { const x = states[g.state]; if (x) { x.demand += g.workersNeeded; x.gap += g.gap; } }
  return {
    schools: schools.map(s => ({
      _id: s._id, code: s.code, name: s.name, state: s.state, lga: s.lga, condition: s.condition, status: s.status, trades: s.trades,
      traineeCapacity: s.traineeCapacity, workshopCount: s.workshopCount,
      lat: s.location?.lat ?? null, lng: s.location?.lng ?? null, approximate: !(s.location?.lat && s.location?.lng),
    })),
    states: Object.values(states).map(x => ({ ...x, trades: [...x.trades], gapIntensity: x.demand ? Math.round((x.gap / x.demand) * 100) / 100 : null })),
    nationalGaps: gaps.filter(g => g.state === 'National'),
  };
}

// ── Report catalogue ────────────────────────────────────────────────────────
const REPORTS = [
  { key: 'national-performance', title: 'National training performance', description: 'Enrolments, certification, completion and attendance by zone and state.' },
  { key: 'school-registration', title: 'School registration status', description: 'Registry coverage, verification backlog and status by state.' },
  { key: 'attendance-variance', title: 'Cohort attendance variance', description: 'Attendance per cohort against the 80% target.' },
  { key: 'assessment-outcomes', title: 'Assessment outcomes', description: 'Results signed off per competency, competent rate and amendments.' },
  { key: 'certificate-issuance', title: 'Certificate issuance', description: 'Certificates issued and revoked by programme and state.' },
  { key: 'facility-condition', title: 'Facility condition', description: 'Condition of verified training facilities, with the poor and critical list.' },
  { key: 'graduate-follow-up', title: 'Graduate follow-up', description: 'Employment, self-employment, income and response rate at 6 months.' },
];
const day = d => (d ? new Date(d).toISOString().slice(0, 10) : '');

const GENERATORS = {
  async 'national-performance'(p) {
    const cohorts = await cohortsIn(p);
    const enrolled = [...new Set(cohorts.flatMap(c => c.traineeIds.map(String)))];
    const ended = cohorts.filter(c => c.status === 'completed' && inRange(c.endDate || c.updatedAt, p));
    const eligible = [...new Set(ended.flatMap(c => c.traineeIds.map(String)))];
    const certifiedFromEnded = await Certificate.countDocuments({ cohortId: { $in: ended.map(c => c._id) }, status: 'issued' });
    const cq = { status: { $in: ['issued', 'revoked'] }, ...(p.from || p.to ? { issuedAt: { ...(p.from ? { $gte: p.from } : {}), ...(p.to ? { $lte: p.to } : {}) } } : {}) };
    const issued = await Certificate.countDocuments(cq);
    const att = await attendanceOver(cohorts.map(c => c._id), p);
    const zones = await funnelByZone(p);
    const people = await Person.find({ _id: { $in: enrolled } }, { state: 1 }).lean();
    const byState = {};
    for (const x of people) (byState[x.state] ||= { state: x.state, enrolled: 0 }).enrolled++;
    return {
      kpis: [kpi('enrolments', enrolled.length), kpi('certificates', issued), kpi('completion_rate', pct(certifiedFromEnded, eligible.length)), kpi('attendance_rate', att.total)],
      tables: [
        { title: 'By geopolitical zone', columns: ['Zone', 'Enrolled', 'Certified'], rows: zones.map(z => [z.zone, z.enrolled, z.certified]) },
        { title: 'Enrolments by state', columns: ['State', 'Zone', 'Enrolled'], rows: Object.values(byState).sort((a, b) => b.enrolled - a.enrolled).map(s => [s.state, zoneOf(s.state) || '', s.enrolled]) },
      ],
    };
  },
  async 'school-registration'(p) {
    const schools = await School.find({}, { name: 1, code: 1, state: 1, status: 1, history: 1, updatedAt: 1 }).lean();
    const submittedIn = schools.filter(s => s.history?.some(h => h.status === 'pending' && inRange(new Date(h.at), p))).length;
    const by = {};
    for (const s of schools.filter(x => x.status !== 'draft')) { const o = (by[s.state] ||= { verified: 0, pending: 0, rejected: 0, suspended: 0 }); o[s.status] = (o[s.status] || 0) + 1; }
    const old = schools.filter(s => s.status === 'pending' && s.updatedAt < new Date(Date.now() - 30 * 86400000));
    return {
      kpis: [kpi('verified_schools', schools.filter(s => s.status === 'verified').length), kpi('pending_schools', schools.filter(s => s.status === 'pending').length),
        { key: 'submitted', label: 'Submitted in period', unit: '', value: submittedIn, definition: 'School registrations submitted for verification in the period', owner: OWNER, refresh: 'Daily', version: DEFINITIONS_VERSION }],
      tables: [
        { title: 'Status by state', columns: ['State', 'Verified', 'Pending', 'Rejected', 'Suspended'], rows: Object.entries(by).sort().map(([s, o]) => [s, o.verified || 0, o.pending || 0, o.rejected || 0, o.suspended || 0]) },
        { title: 'Waiting more than 30 days for verification', columns: ['Code', 'School', 'State', 'Last update'], rows: old.map(s => [s.code || '', s.name, s.state, day(s.updatedAt)]) },
      ],
    };
  },
  async 'attendance-variance'(p) {
    const cohorts = await cohortsIn(p);
    const att = await attendanceOver(cohorts.map(c => c._id), p);
    const rows = cohorts.map(c => { const o = att.by[String(c._id)]; const r = o ? att.rateOf(o) : null; return { c, o, r }; }).filter(x => x.o);
    return {
      kpis: [kpi('attendance_rate', att.total), kpi('cohorts_below', rows.filter(x => x.r !== null && x.r < 80).length)],
      tables: [{ title: 'Attendance by cohort (target 80%)', columns: ['Cohort', 'Name', 'State', 'Present', 'Late', 'Absent', 'Excused', 'Rate %', 'Variance (pts)'],
        rows: rows.sort((a, b) => (a.r ?? 101) - (b.r ?? 101)).map(({ c, o, r }) => [c.code, c.name, c.state, o.present, o.late, o.absent, o.excused, r ?? '', r === null ? '' : r - 80]) }],
    };
  },
  async 'assessment-outcomes'(p) {
    const results = await Result.find({ status: 'signed' }, { competencyCode: 1, outcome: 1, signedBy: 1, amendments: 1 }).lean();
    const signed = results.filter(r => inRange(r.signedBy?.at, p));
    const by = {};
    for (const r of signed) { const o = (by[r.competencyCode] ||= { signed: 0, competent: 0 }); o.signed++; if (r.outcome === 'competent') o.competent++; }
    const amends = results.flatMap(r => r.amendments || []).filter(a => inRange(a.requestedBy?.at, p));
    return {
      kpis: [kpi('competent_rate', pct(signed.filter(r => r.outcome === 'competent').length, signed.length)),
        kpi('amendments', amends.length, { detail: `${amends.filter(a => a.status === 'approved').length} approved · ${amends.filter(a => a.status === 'rejected').length} rejected · ${amends.filter(a => a.status === 'pending').length} pending` })],
      tables: [{ title: 'By competency', columns: ['Competency', 'Signed off', 'Competent', 'Not yet competent', 'Competent %'],
        rows: Object.entries(by).sort().map(([k, o]) => [k, o.signed, o.competent, o.signed - o.competent, pct(o.competent, o.signed)]) }],
    };
  },
  async 'certificate-issuance'(p) {
    const certs = await Certificate.find({ status: { $in: ['issued', 'revoked'] } }).lean();
    const issued = certs.filter(c => inRange(c.issuedAt, p));
    const revoked = certs.filter(c => c.status === 'revoked' && inRange(c.revokedBy?.at, p));
    const cohorts = await Cohort.find({ _id: { $in: issued.map(c => c.cohortId) } }, { state: 1 }).lean();
    const stateOf = Object.fromEntries(cohorts.map(c => [String(c._id), c.state]));
    const byProg = {}, byState = {};
    for (const c of issued) { byProg[c.programmeName] = (byProg[c.programmeName] || 0) + 1; const s = stateOf[String(c.cohortId)] || ''; byState[s] = (byState[s] || 0) + 1; }
    return {
      kpis: [kpi('certificates', issued.length), kpi('revoked', revoked.length)],
      tables: [
        { title: 'By programme', columns: ['Programme', 'Issued'], rows: Object.entries(byProg).sort((a, b) => b[1] - a[1]) },
        { title: 'By state (where trained)', columns: ['State', 'Issued'], rows: Object.entries(byState).sort((a, b) => b[1] - a[1]) },
        { title: 'Revoked in the period', columns: ['Number', 'Holder', 'Programme', 'Revoked on', 'Reason'], rows: revoked.map(c => [c.number, c.holderName, c.programmeName, day(c.revokedBy?.at), c.revokeReason]) },
      ],
    };
  },
  async 'facility-condition'() {
    const schools = await School.find({ status: 'verified' }, { name: 1, code: 1, state: 1, condition: 1, lastVerifiedAt: 1, powerSource: 1, waterAccess: 1, accessibility: 1 }).lean();
    const cond = { Good: 0, Fair: 0, Poor: 0, Critical: 0, 'Not rated': 0 };
    for (const s of schools) cond[s.condition || 'Not rated'] = (cond[s.condition || 'Not rated'] || 0) + 1;
    const bad = schools.filter(s => ['Poor', 'Critical'].includes(s.condition));
    return {
      kpis: [kpi('verified_schools', schools.length), kpi('poor_facilities', bad.length)],
      tables: [
        { title: 'Condition of verified schools', columns: ['Condition', 'Schools', '% of verified'], rows: Object.entries(cond).map(([k, n]) => [k, n, pct(n, schools.length) ?? 0]) },
        { title: 'Poor or critical facilities', columns: ['Code', 'School', 'State', 'Condition', 'Power', 'Water', 'Accessibility', 'Last verified'],
          rows: bad.map(s => [s.code, s.name, s.state, s.condition, s.powerSource, s.waterAccess, s.accessibility, day(s.lastVerifiedAt)]) },
      ],
    };
  },
  async 'graduate-follow-up'(p) {
    const o = await outcomes(p);
    const label = { employed: 'Employed', self_employed: 'Self-employed', further_training: 'Further training', unemployed: 'Not working', unreachable: 'Not reached' };
    const ch = { sms: 'SMS', call_centre: 'Call centre', employer_survey: 'Employer survey', in_person: 'In person' };
    return {
      kpis: o.kpis,
      tables: [
        { title: 'Outcomes by zone (graduates reached)', columns: ['Zone', 'Reached', 'Employed', 'Self-employed'], rows: o.zones.map(z => [z.zone, z.reached, z.employed, z.self_employed]) },
        { title: 'Follow-up results', columns: ['Outcome', 'Graduates'], rows: o.byStatus.map(s => [label[s.status], s.n]) },
        { title: 'Channel used', columns: ['Channel', 'Follow-ups'], rows: o.byChannel.map(c => [ch[c.channel], c.n]) },
      ],
      notes: [`${o.counts.due} graduates are due a 6-month follow-up; ${o.counts.dueReached} have been reached.`],
    };
  },
};

async function generate(key, period) {
  const def = REPORTS.find(r => r.key === key);
  if (!def) return null;
  const data = await GENERATORS[key](period);
  return { ...def, data: { ...data, generatedAt: new Date().toISOString(), definitionsVersion: DEFINITIONS_VERSION } };
}

module.exports = { DEFINITIONS, DEFINITIONS_VERSION, OWNER, REPORTS, generate, outcomes, funnelByZone, skillsGaps, skillsMap, kpi };

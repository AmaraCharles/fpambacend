'use strict';
// Attendance and completion figures for the training registry (phase 2).
// Attendance rate = (present + late) ÷ (present + late + absent); excused
// sessions are left out. Only closed sessions count, so a session in
// progress never drags a rate down.
const { Session, Result, Cohort } = require('../models/Cdr');

const rate = c => { const d = c.present + c.late + c.absent; return d ? Math.round(((c.present + c.late) / d) * 100) : null; };
const blank = () => ({ present: 0, late: 0, absent: 0, excused: 0, sessions: 0 });

// { [cohortId]: { present, late, absent, excused, sessions, rate } }
async function cohortAttendance(cohortIds, since) {
  const match = { cohortId: { $in: cohortIds }, status: 'closed' };
  if (since) match.closedAt = { $gte: since };
  const rows = await Session.aggregate([
    { $match: match },
    { $project: { cohortId: 1, attendance: 1 } },
    { $facet: {
      sessions: [{ $group: { _id: '$cohortId', n: { $sum: 1 } } }],
      marks: [{ $unwind: '$attendance' }, { $group: { _id: { c: '$cohortId', s: '$attendance.status' }, n: { $sum: 1 } } }],
    } },
  ]);
  const out = {};
  const get = id => (out[String(id)] ||= blank());
  for (const s of rows[0]?.sessions || []) get(s._id).sessions = s.n;
  for (const m of rows[0]?.marks || []) get(m._id.c)[m._id.s] += m.n;
  for (const k of Object.keys(out)) out[k].rate = rate(out[k]);
  return out;
}

// { [personId]: { present, late, absent, excused, sessions, rate } } within one cohort (or all cohorts if cohortId is null)
async function personAttendance(personIds, cohortId) {
  const match = { status: 'closed', 'attendance.personId': { $in: personIds } };
  if (cohortId) match.cohortId = cohortId;
  const rows = await Session.aggregate([
    { $match: match },
    { $unwind: '$attendance' },
    { $match: { 'attendance.personId': { $in: personIds } } },
    { $group: { _id: { p: '$attendance.personId', s: '$attendance.status' }, n: { $sum: 1 } } },
  ]);
  const out = {};
  for (const r of rows) { const o = (out[String(r._id.p)] ||= blank()); o[r._id.s] += r.n; o.sessions += r.n; }
  for (const k of Object.keys(out)) out[k].rate = rate(out[k]);
  return out;
}

// Signed "competent" results per trainee in a cohort: { [personId]: Set(codes) }
async function competentSets(cohortId) {
  const rows = await Result.find({ cohortId, status: 'signed', outcome: 'competent' }, { personId: 1, competencyCode: 1 }).lean();
  const out = {};
  for (const r of rows) (out[String(r.personId)] ||= new Set()).add(r.competencyCode);
  return out;
}

// Completion rate across completed cohorts: trainees competent in every
// competency of their cohort ÷ trainees enrolled. null when no cohort has finished.
async function completionRate() {
  const done = await Cohort.find({ status: 'completed' }, { traineeIds: 1, competencies: 1 }).lean();
  let enrolled = 0, completed = 0;
  for (const c of done) {
    if (!c.traineeIds.length) continue;
    const sets = await competentSets(c._id);
    enrolled += c.traineeIds.length;
    completed += c.traineeIds.filter(t => c.competencies.length && c.competencies.every(code => sets[String(t)]?.has(code))).length;
  }
  return enrolled ? Math.round((completed / enrolled) * 100) : null;
}

module.exports = { cohortAttendance, personAttendance, competentSets, completionRate, rate };

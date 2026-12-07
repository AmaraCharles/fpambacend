'use strict';
// Building Training & Maintenance Capacity Development Registry (BTM-CDR), phase 1:
// training schools, programmes & trades (with versioned curricula), competencies,
// and people (trainers and trainees).
const mongoose = require('mongoose');
const { Schema, Types } = mongoose;

const fileSchema = new Schema({
  fileId:   { type: Types.ObjectId, required: true },
  name:     { type: String, default: '' },
  kind:     { type: String, default: 'other' },   // site_plan | accreditation | ownership | licence | id | other
  mimeType: String,
  size:     Number,
  at:       { type: Date, default: Date.now },
}, { _id: true });

const historySchema = new Schema({
  status: String, note: { type: String, default: '' }, by: { type: String, default: '' }, at: { type: Date, default: Date.now },
}, { _id: false });

// ── Training schools ─────────────────────────────────────────────────────────
const SCHOOL_STATUSES = ['draft', 'pending', 'verified', 'rejected', 'suspended'];
const schoolSchema = new Schema({
  code:   { type: String, unique: true, sparse: true },          // SCH-FC-2026-0042, assigned on submission
  status: { type: String, enum: SCHOOL_STATUSES, default: 'draft' },
  source: { type: String, enum: ['portal', 'staff'], default: 'staff' },
  // 1. Identity
  name:          { type: String, trim: true, maxlength: 200, default: '' },
  ownership:     { type: String, enum: ['', 'Federal', 'State', 'Local Government', 'Private', 'NGO / Faith-based'], default: '' },
  institutionType: { type: String, maxlength: 80, default: '' },  // e.g. Technical college, Vocational centre
  accreditationBody:   { type: String, maxlength: 120, default: '' },
  accreditationNumber: { type: String, maxlength: 80, default: '' },
  yearEstablished: { type: Number, min: 1900, max: 2100 },
  // 2. Location
  state:   { type: String, default: '' },
  lga:     { type: String, maxlength: 80, default: '' },
  address: { type: String, maxlength: 300, default: '' },
  location: { lat: Number, lng: Number },
  assetId: { type: String, default: '' },                         // when the school is a federal building on the asset register
  // 3. Infrastructure
  buildingType:  { type: String, maxlength: 80, default: '' },     // Purpose-built, Converted, Shared…
  workshopCount: { type: Number, min: 0, max: 500 },
  powerSource:   { type: String, maxlength: 80, default: '' },
  waterAccess:   { type: String, maxlength: 80, default: '' },
  accessibility: { type: String, enum: ['', 'Full', 'Partial', 'None'], default: '' },
  condition:     { type: String, enum: ['', 'Good', 'Fair', 'Poor', 'Critical'], default: '' },
  // 4. Capacity
  traineeCapacity: { type: Number, min: 0, max: 100000 },
  trainerCount:    { type: Number, min: 0, max: 10000 },
  trades:          [{ type: String }],                             // programme trade codes offered
  // 5. Contacts
  contact: {
    headName:  { type: String, maxlength: 120, default: '' },
    headTitle: { type: String, maxlength: 80, default: '' },
    phone:     { type: String, maxlength: 30, default: '' },
    email:     { type: String, maxlength: 160, default: '' },
  },
  // 6. Documents
  documents: [fileSchema],
  // 7. Verification
  declaration: { name: String, at: Date },                          // applicant's declaration on submit
  verification: { by: Types.ObjectId, byName: String, at: Date, note: String },
  lastVerifiedAt: Date,
  history: [historySchema],
  // Portal applications: private continue link (only the hash is stored).
  portalTokenHash: { type: String, index: true, sparse: true },
  createdBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
schoolSchema.index({ status: 1, state: 1 });
schoolSchema.index({ name: 1, state: 1 });

// ── Programmes & trades ──────────────────────────────────────────────────────
const curriculumSchema = new Schema({
  version:  { type: Number, required: true },
  units:    [{ title: { type: String, required: true }, hours: { type: Number, min: 0 }, _id: false }],
  competencies: [{ type: String }],                                // competency codes
  note:     { type: String, default: '' },
  by:       { type: String, default: '' },
  at:       { type: Date, default: Date.now },
}, { _id: false });

const programmeSchema = new Schema({
  tradeCode:  { type: String, required: true, unique: true, uppercase: true, trim: true },   // immutable, e.g. ELC-02
  name:       { type: String, required: true, trim: true, maxlength: 160 },
  trade:      { type: String, required: true, trim: true, maxlength: 80 },                   // e.g. Electrical Installation
  level:      { type: String, maxlength: 40, default: '' },                                  // e.g. Level 2
  totalHours: { type: Number, min: 0, max: 10000 },
  delivery:   { type: String, enum: ['Classroom', 'Practical', 'Blended'], default: 'Blended' },
  assessmentMode: { type: String, maxlength: 80, default: 'Practical + theory' },
  status:     { type: String, enum: ['draft', 'published', 'retired'], default: 'draft' },
  curriculum: [curriculumSchema],                                   // versions, newest last; past versions never change
  createdBy:  { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// ── Competencies ─────────────────────────────────────────────────────────────
const competencySchema = new Schema({
  code:      { type: String, required: true, unique: true, uppercase: true, trim: true },    // immutable, e.g. ELC-TST-07
  title:     { type: String, required: true, trim: true, maxlength: 160 },
  tradeCode: { type: String, default: '' },
  knowledge: { type: String, maxlength: 1000, default: '' },
  criteria:  [{ type: String, maxlength: 300 }],                    // observable practical criteria (scored in assessment)
  tools:     { type: String, maxlength: 500, default: '' },
  hse:       { type: String, maxlength: 500, default: '' },
  assessment:{ type: String, maxlength: 300, default: '' },
  status:    { type: String, enum: ['active', 'retired'], default: 'active' },
}, { timestamps: true });

// ── People: trainers and trainees ────────────────────────────────────────────
const personSchema = new Schema({
  code:     { type: String, required: true, unique: true },        // TNR-FC-2026-0001 / TRN-FC-2026-0001
  kind:     { type: String, enum: ['trainer', 'trainee'], required: true },
  name:     { type: String, required: true, trim: true, maxlength: 160 },
  gender:   { type: String, enum: ['', 'Female', 'Male', 'Prefer not to say'], default: '' },
  phone:    { type: String, maxlength: 30, default: '' },
  email:    { type: String, maxlength: 160, default: '' },
  idNumber: { type: String, maxlength: 40, default: '' },          // NIN or other ID: staff-only, never public
  state:    { type: String, default: '' },
  schoolId: { type: Types.ObjectId, ref: 'CdrSchool', default: null },
  trades:   [{ type: String }],                                    // trade codes
  status:   { type: String, default: 'active' },                   // trainer: pending | verified | suspended; trainee: active | completed | withdrawn
  // Trainer
  licenceNumber: { type: String, maxlength: 60, default: '' },
  licenceExpiry: Date,
  // Trainee
  enrolledAt: Date,
  consent:   { given: { type: Boolean, default: false }, at: Date, by: String },   // NDPA consent recorded at registration
  evidence:  [fileSchema],
  history:   [historySchema],
  // Phase 3: digital skills passport. The share link holds a random token; only
  // its hash is stored. Detail (competencies, training history) is shown only
  // when the trainee has agreed to it.
  passport: {
    tokenHash: { type: String, index: true, sparse: true },
    createdAt: Date, createdBy: String,
    detail:    { type: Boolean, default: false },
    detailConsent: { at: Date, by: String },
    revokedAt: Date, revokedBy: String,
  },
  createdBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
personSchema.index({ kind: 1, status: 1 });
personSchema.index({ schoolId: 1 });
personSchema.index({ licenceExpiry: 1 });

// ── Phase 2: cohorts, sessions & attendance, assessment results ─────────────
const COHORT_STATUSES = ['planning', 'published', 'completed', 'cancelled'];
const cohortSchema = new Schema({
  code:        { type: String, required: true, unique: true },     // COH-FC-2026-0001
  name:        { type: String, required: true, trim: true, maxlength: 160 },
  programmeId: { type: Types.ObjectId, ref: 'CdrProgramme', required: true },
  tradeCode:   { type: String, default: '' },
  // Snapshot of the curriculum the cohort is taught and assessed against (fixed at publish).
  curriculumVersion: Number,
  competencies: [{ type: String }],
  schoolId:    { type: Types.ObjectId, ref: 'CdrSchool', required: true },
  state:       { type: String, default: '' },
  trainerIds:  [{ type: Types.ObjectId, ref: 'CdrPerson' }],
  traineeIds:  [{ type: Types.ObjectId, ref: 'CdrPerson' }],
  startDate:   Date,
  endDate:     Date,
  status:      { type: String, enum: COHORT_STATUSES, default: 'planning' },
  history:     [historySchema],
  createdBy:   { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
cohortSchema.index({ status: 1 });
cohortSchema.index({ traineeIds: 1 });
cohortSchema.index({ trainerIds: 1 });

const ATTENDANCE_STATUSES = ['present', 'late', 'absent', 'excused'];
const markSchema = new Schema({
  personId: { type: Types.ObjectId, ref: 'CdrPerson', required: true },
  code:     String,
  status:   { type: String, enum: ATTENDANCE_STATUSES, required: true },
  method:   { type: String, enum: ['qr', 'manual', 'auto'], default: 'manual' },   // auto = marked absent when the session closed
  at:       { type: Date, default: Date.now },                    // when the trainee was scanned / marked (device time)
  by:       { type: String, default: '' },
  note:     { type: String, default: '' },
  clientId: { type: String, default: '' },                         // de-duplicates offline re-sends
}, { _id: false });

const sessionSchema = new Schema({
  cohortId:  { type: Types.ObjectId, ref: 'CdrCohort', required: true, index: true },
  date:      { type: String, required: true },                     // YYYY-MM-DD (WAT)
  start:     { type: String, default: '09:00' },                   // HH:MM
  end:       { type: String, default: '13:00' },
  topic:     { type: String, maxlength: 160, default: '' },
  lateAfter: { type: Number, min: 0, max: 240, default: 15 },      // minutes after start
  status:    { type: String, enum: ['scheduled', 'live', 'closed'], default: 'scheduled' },
  openedAt:  Date,
  closedAt:  Date,
  attendance: [markSchema],
}, { timestamps: true });
sessionSchema.index({ cohortId: 1, date: 1 });

const amendmentSchema = new Schema({
  reason:      { type: String, required: true },
  proposed:    { scores: [Number], outcome: String, notes: String },
  status:      { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  requestedBy: { id: Types.ObjectId, name: String, at: { type: Date, default: Date.now } },
  decidedBy:   { id: Types.ObjectId, name: String, at: Date },
  decisionNote:{ type: String, default: '' },
}, { _id: true });

const resultSchema = new Schema({
  cohortId:       { type: Types.ObjectId, ref: 'CdrCohort', required: true },
  personId:       { type: Types.ObjectId, ref: 'CdrPerson', required: true },
  personCode:     String,
  competencyCode: { type: String, required: true },
  criteria:       [{ text: String, score: { type: Number, min: 0, max: 4, default: null }, _id: false }],
  notes:          { type: String, maxlength: 2000, default: '' },
  outcome:        { type: String, enum: ['', 'competent', 'not_yet_competent'], default: '' },
  status:         { type: String, enum: ['draft', 'signed'], default: 'draft' },
  evidence:       [fileSchema],
  signedBy:       { id: Types.ObjectId, name: String, at: Date },
  amendments:     [amendmentSchema],
  history:        [historySchema],
}, { timestamps: true });
resultSchema.index({ cohortId: 1, personId: 1, competencyCode: 1 }, { unique: true });
resultSchema.index({ personId: 1 });
resultSchema.index({ 'amendments.status': 1 });

// ── Phase 3: certificates ───────────────────────────────────────────────────
// requested (eligibility checked) → issued (approved; number + QR) | rejected; issued → revoked.
const CERT_STATUSES = ['requested', 'issued', 'rejected', 'revoked'];
const who = { id: Types.ObjectId, name: String, at: Date };
const certificateSchema = new Schema({
  number:     { type: String, unique: true, sparse: true },       // BCTM-26-004829, assigned when issued
  checkCode:  { type: String, default: '' },                       // 6 characters printed on the certificate and in the QR
  status:     { type: String, enum: CERT_STATUSES, default: 'requested' },
  personId:   { type: Types.ObjectId, ref: 'CdrPerson', required: true },
  cohortId:   { type: Types.ObjectId, ref: 'CdrCohort', required: true },
  // Snapshot at request time, so the certificate never changes if records are edited later.
  holderName: String, personCode: String,
  programmeName: String, tradeCode: String, trade: String, level: String,
  schoolName: String, cohortCode: String, curriculumVersion: Number,
  competencies: [{ code: String, title: String, _id: false }],
  attendanceRate: Number,
  requestedBy: who, decidedBy: who, decisionNote: { type: String, default: '' },
  issuedAt:   Date,
  revokedBy:  who, revokeReason: { type: String, default: '' },
  history:    [historySchema],
}, { timestamps: true });
certificateSchema.index({ personId: 1, cohortId: 1 });
certificateSchema.index({ status: 1, createdAt: -1 });

// ── Phase 4: graduate follow-up, skills demand, governed reports ────────────
const FOLLOWUP_STATUSES = ['employed', 'self_employed', 'further_training', 'unemployed', 'unreachable'];
const followUpSchema = new Schema({
  personId:   { type: Types.ObjectId, ref: 'CdrPerson', required: true },
  certificateId: { type: Types.ObjectId, ref: 'CdrCertificate' },
  round:      { type: String, enum: ['3m', '6m', '12m'], default: '6m' },     // months after certification
  channel:    { type: String, enum: ['sms', 'call_centre', 'employer_survey', 'in_person'], required: true },
  status:     { type: String, enum: FOLLOWUP_STATUSES, required: true },
  inTrade:    { type: Boolean, default: null },                              // working in the trade trained for
  monthlyIncome: { type: Number, min: 0, max: 100000000 },                    // naira
  employer:   { type: String, maxlength: 160, default: '' },                 // staff-only
  state:      { type: String, default: '' },                                 // where the graduate now works
  note:       { type: String, maxlength: 500, default: '' },
  recordedBy: { id: Types.ObjectId, name: String },
  contactedAt:{ type: Date, default: Date.now },
}, { timestamps: true });
followUpSchema.index({ personId: 1, round: 1 });
followUpSchema.index({ contactedAt: -1 });

const demandSchema = new Schema({
  tradeCode:  { type: String, default: '' },         // a programme trade code, when there is one
  trade:      { type: String, required: true, trim: true, maxlength: 80 },
  state:      { type: String, default: 'National' },
  workersNeeded: { type: Number, min: 0, max: 10000000, required: true },
  level:      { type: String, enum: ['High', 'Medium', 'Low'], default: 'Medium' },
  source:     { type: String, maxlength: 160, default: '' },  // e.g. Employer survey Q1 2026, FMHUD project pipeline
  period:     { type: String, maxlength: 40, default: '' },
  note:       { type: String, maxlength: 500, default: '' },
  createdBy:  { id: Types.ObjectId, name: String },
}, { timestamps: true });

const REPORT_STATUSES = ['draft', 'review', 'approved'];
const reportSchema = new Schema({
  reportKey:  { type: String, required: true },
  title:      String,
  definitionVersion: String,
  period:     { from: Date, to: Date, label: String },
  status:     { type: String, enum: REPORT_STATUSES, default: 'draft' },
  data:       { type: Schema.Types.Mixed },             // frozen snapshot: kpis, tables, notes
  generatedBy:{ id: Types.ObjectId, name: String, at: Date },
  submittedBy:{ id: Types.ObjectId, name: String, at: Date },
  approvedBy: { id: Types.ObjectId, name: String, at: Date },
  history:    [historySchema],
}, { timestamps: true });
reportSchema.index({ reportKey: 1, createdAt: -1 });

module.exports = {
  FollowUp: mongoose.model('CdrFollowUp', followUpSchema, 'cdr_followups'),
  SkillDemand: mongoose.model('CdrSkillDemand', demandSchema, 'cdr_skill_demand'),
  Report: mongoose.model('CdrReport', reportSchema, 'cdr_reports'),
  FOLLOWUP_STATUSES, REPORT_STATUSES,
  Certificate: mongoose.model('CdrCertificate', certificateSchema, 'cdr_certificates'),
  CERT_STATUSES,
  School: mongoose.model('CdrSchool', schoolSchema, 'cdr_schools'),
  Programme: mongoose.model('CdrProgramme', programmeSchema, 'cdr_programmes'),
  Competency: mongoose.model('CdrCompetency', competencySchema, 'cdr_competencies'),
  Person: mongoose.model('CdrPerson', personSchema, 'cdr_people'),
  Cohort: mongoose.model('CdrCohort', cohortSchema, 'cdr_cohorts'),
  Session: mongoose.model('CdrSession', sessionSchema, 'cdr_sessions'),
  Result: mongoose.model('CdrResult', resultSchema, 'cdr_results'),
  SCHOOL_STATUSES, COHORT_STATUSES, ATTENDANCE_STATUSES,
};

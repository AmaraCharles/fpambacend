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
  createdBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
personSchema.index({ kind: 1, status: 1 });
personSchema.index({ schoolId: 1 });
personSchema.index({ licenceExpiry: 1 });

module.exports = {
  School: mongoose.model('CdrSchool', schoolSchema, 'cdr_schools'),
  Programme: mongoose.model('CdrProgramme', programmeSchema, 'cdr_programmes'),
  Competency: mongoose.model('CdrCompetency', competencySchema, 'cdr_competencies'),
  Person: mongoose.model('CdrPerson', personSchema, 'cdr_people'),
  SCHOOL_STATUSES,
};

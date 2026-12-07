'use strict';
// Shared rules for the training registry: which school fields can be set (by
// staff or through the school portal), what a submission needs, and the
// starter trades.
const { STATES } = require('../utils/cdr');

const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const num = (v, min, max) => {
  if (v === '' || v === null || v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : undefined;
};
const oneOf = (v, list) => (list.includes(v) ? v : '');

/** The school fields a form may set. Status, code and verification are never set this way. */
function schoolFields(b) {
  const out = {};
  const set = (k, v) => { if (b[k] !== undefined) out[k] = v; };
  set('name', str(b.name, 200));
  set('ownership', oneOf(b.ownership, ['Federal', 'State', 'Local Government', 'Private', 'NGO / Faith-based']));
  set('institutionType', str(b.institutionType, 80));
  set('accreditationBody', str(b.accreditationBody, 120));
  set('accreditationNumber', str(b.accreditationNumber, 80));
  set('yearEstablished', num(b.yearEstablished, 1900, new Date().getFullYear()));
  set('state', STATES.includes(b.state) ? b.state : '');
  set('lga', str(b.lga, 80));
  set('address', str(b.address, 300));
  if (b.location !== undefined) {
    const lat = Number(b.location?.lat), lng = Number(b.location?.lng);
    out.location = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
  }
  set('assetId', str(b.assetId, 60));
  set('buildingType', str(b.buildingType, 80));
  set('workshopCount', num(b.workshopCount, 0, 500));
  set('powerSource', str(b.powerSource, 80));
  set('waterAccess', str(b.waterAccess, 80));
  set('accessibility', oneOf(b.accessibility, ['Full', 'Partial', 'None']));
  set('condition', oneOf(b.condition, ['Good', 'Fair', 'Poor', 'Critical']));
  set('traineeCapacity', num(b.traineeCapacity, 0, 100000));
  set('trainerCount', num(b.trainerCount, 0, 10000));
  if (b.trades !== undefined) out.trades = [...new Set((Array.isArray(b.trades) ? b.trades : []).map(t => str(t, 20).toUpperCase()).filter(Boolean))].slice(0, 30);
  if (b.contact !== undefined) {
    const c = b.contact || {};
    out.contact = { headName: str(c.headName, 120), headTitle: str(c.headTitle, 80), phone: str(c.phone, 30), email: str(c.email, 160) };
  }
  return out;
}

/** Plain-language list of what's missing before a school can be submitted. */
function missingForSubmit(s) {
  const m = [];
  if (!s.name) m.push('school name');
  if (!s.ownership) m.push('ownership');
  if (!s.state) m.push('state');
  if (!s.lga) m.push('LGA');
  if (!s.address) m.push('address');
  if (s.workshopCount === undefined || s.workshopCount === null) m.push('number of workshops');
  if (!s.condition) m.push('condition rating');
  if (!s.traineeCapacity) m.push('trainee capacity');
  if (!s.trades || !s.trades.length) m.push('at least one trade offered');
  if (!s.contact?.headName) m.push("head of school's name");
  if (!s.contact?.phone && !s.contact?.email) m.push('a phone number or email');
  if (s.contact?.email && !/^\S+@\S+\.\S+$/.test(s.contact.email)) m.push('a valid email');
  return m;
}

// Starter trades, added as drafts when staff ask for them. Curricula and
// competencies are filled in by the division before publishing.
const STARTER_PROGRAMMES = [
  { tradeCode: 'ELC-01', trade: 'Electrical Installation', name: 'Electrical Installation', level: 'Level 1', delivery: 'Blended', assessmentMode: 'Practical + theory' },
  { tradeCode: 'MSN-01', trade: 'Masonry & Finishing', name: 'Masonry & Finishing', level: 'Level 1', delivery: 'Practical', assessmentMode: 'Practical + theory' },
  { tradeCode: 'PLM-01', trade: 'Plumbing Systems', name: 'Plumbing Systems', level: 'Level 1', delivery: 'Blended', assessmentMode: 'Practical + theory' },
  { tradeCode: 'CPJ-01', trade: 'Carpentry & Joinery', name: 'Carpentry & Joinery', level: 'Level 1', delivery: 'Practical', assessmentMode: 'Practical + theory' },
  { tradeCode: 'WLD-01', trade: 'Welding & Fabrication', name: 'Welding & Fabrication', level: 'Level 1', delivery: 'Practical', assessmentMode: 'Practical + theory' },
  { tradeCode: 'SPV-01', trade: 'Solar PV Installation', name: 'Solar PV Installation', level: 'Level 1', delivery: 'Blended', assessmentMode: 'Practical + theory' },
];

module.exports = { schoolFields, missingForSubmit, STARTER_PROGRAMMES };

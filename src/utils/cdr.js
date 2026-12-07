'use strict';
// Shared helpers for the Building Training & Maintenance Capacity Development
// Registry (BTM-CDR): state codes, geopolitical zones and registry IDs.
const mongoose = require('mongoose');

// Two-letter codes used in registry IDs, e.g. SCH-FC-2026-0042.
const STATE_CODES = {
  Abia: 'AB', Adamawa: 'AD', 'Akwa Ibom': 'AK', Anambra: 'AN', Bauchi: 'BA', Bayelsa: 'BY', Benue: 'BE', Borno: 'BO',
  'Cross River': 'CR', Delta: 'DE', Ebonyi: 'EB', Edo: 'ED', Ekiti: 'EK', Enugu: 'EN', FCT: 'FC', Gombe: 'GO',
  Imo: 'IM', Jigawa: 'JI', Kaduna: 'KD', Kano: 'KN', Katsina: 'KT', Kebbi: 'KE', Kogi: 'KO', Kwara: 'KW',
  Lagos: 'LA', Nasarawa: 'NA', Niger: 'NI', Ogun: 'OG', Ondo: 'ON', Osun: 'OS', Oyo: 'OY', Plateau: 'PL',
  Rivers: 'RI', Sokoto: 'SO', Taraba: 'TA', Yobe: 'YO', Zamfara: 'ZA',
};
const STATES = Object.keys(STATE_CODES);

const ZONES = {
  'North Central': ['Benue', 'FCT', 'Kogi', 'Kwara', 'Nasarawa', 'Niger', 'Plateau'],
  'North East': ['Adamawa', 'Bauchi', 'Borno', 'Gombe', 'Taraba', 'Yobe'],
  'North West': ['Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Sokoto', 'Zamfara'],
  'South East': ['Abia', 'Anambra', 'Ebonyi', 'Enugu', 'Imo'],
  'South South': ['Akwa Ibom', 'Bayelsa', 'Cross River', 'Delta', 'Edo', 'Rivers'],
  'South West': ['Ekiti', 'Lagos', 'Ogun', 'Ondo', 'Osun', 'Oyo'],
};
const zoneOf = state => Object.keys(ZONES).find(z => ZONES[z].includes(state)) || null;

// Atomic sequence per key (e.g. "SCH-FC-2026"), so concurrent saves never collide.
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false });
const Counter = mongoose.models.CdrCounter || mongoose.model('CdrCounter', counterSchema, 'cdr_counters');

async function nextSeq(key) {
  const c = await Counter.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { new: true, upsert: true }).lean();
  return c.seq;
}

/** {entity}-{stateCode}-{year}-{sequence}, e.g. SCH-FC-2026-0042. */
async function registryId(entity, state, year = new Date().getFullYear()) {
  const sc = STATE_CODES[state] || 'XX';
  const prefix = `${entity}-${sc}-${year}`;
  const n = await nextSeq(prefix);
  return `${prefix}-${String(n).padStart(4, '0')}`;
}

module.exports = { STATE_CODES, STATES, ZONES, zoneOf, registryId, nextSeq };

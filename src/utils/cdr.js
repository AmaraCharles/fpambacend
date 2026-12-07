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

// Approximate state centres (lat, lng) for the skills map when a school has no coordinates.
const STATE_CENTROIDS = {
  Abia: [5.45, 7.52], Adamawa: [9.33, 12.4], 'Akwa Ibom': [5.0, 7.85], Anambra: [6.22, 6.94], Bauchi: [10.5, 10.0], Bayelsa: [4.77, 6.07],
  Benue: [7.34, 8.74], Borno: [11.88, 13.15], 'Cross River': [5.87, 8.6], Delta: [5.7, 5.93], Ebonyi: [6.26, 8.01], Edo: [6.63, 5.93],
  Ekiti: [7.72, 5.31], Enugu: [6.54, 7.44], FCT: [8.9, 7.18], Gombe: [10.36, 11.19], Imo: [5.57, 7.06], Jigawa: [12.23, 9.56],
  Kaduna: [10.38, 7.71], Kano: [11.75, 8.52], Katsina: [12.38, 7.63], Kebbi: [11.49, 4.23], Kogi: [7.73, 6.69], Kwara: [8.97, 4.39],
  Lagos: [6.52, 3.58], Nasarawa: [8.54, 8.31], Niger: [9.93, 5.6], Ogun: [6.98, 3.47], Ondo: [6.91, 5.15], Osun: [7.56, 4.52],
  Oyo: [8.16, 3.62], Plateau: [9.22, 9.52], Rivers: [4.84, 6.91], Sokoto: [13.05, 5.32], Taraba: [7.99, 10.77], Yobe: [12.29, 11.44], Zamfara: [12.12, 6.22],
};

module.exports = { STATE_CODES, STATES, ZONES, zoneOf, registryId, nextSeq, STATE_CENTROIDS };

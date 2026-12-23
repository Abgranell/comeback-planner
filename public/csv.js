// Reads the workout file from Hevy: Profile > Settings > Export & Import Data > Export Data > Export Workouts.
const LB_KG = 0.45359237, MILE = 1609.344;
// Month names by their first letters, since the export may follow the phone's language (en, es, ca, fr, de, it, pt).
const MONTHS = [/^(jan|ene|gen|jän)/, /^(feb|fév|fev)/, /^(mar|mär|març)/, /^(apr|abr|avr)/, /^(may|mai|mag)/, /^(jun|juin|giu)/, /^(jul|juil|lug)/, /^(aug|ago|aoû|aou)/, /^(sep|set)/, /^(oct|okt|ott|out)/, /^(nov)/, /^(dec|dic|des|déc|dez)/];

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const head = text.slice(0, text.search(/[\r\n]|$/)), sep = head.split(';').length > head.split(',').length ? ';' : ',';
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

export function parseDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d))?/);
  if (m) { const d = /Z$|[+-]\d\d:?\d\d$/.test(s) ? new Date(s.replace(' ', 'T')) : new Date(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)); return Number.isNaN(+d) ? null : d; }
  const year = s.match(/\b(\d{4})\b/), word = s.toLowerCase().match(/\p{L}{3,}/gu) || [];
  const month = word.map((w) => MONTHS.findIndex((r) => r.test(w))).find((i) => i >= 0);
  const day = s.match(/(?:^|\D)(\d{1,2})(?!\d|:)/), time = s.match(/(\d{1,2}):(\d\d)/);
  if (!year || month == null || !day) return null;
  let h = time ? +time[1] : 12;
  if (/p\.?\s?m/i.test(s) && h < 12) h += 12; else if (/\da?\s?a\.?\s?m\b/i.test(s) && h === 12) h = 0;
  const d = new Date(+year[1], month, +day[1], h, time ? +time[2] : 0);
  return d.getDate() === +day[1] ? d : null;
}

export function workoutsFromCsv(text) {
  const [head = [], ...rows] = parseCsv(text), at = Object.fromEntries(head.map((h, i) => [h.trim().toLowerCase(), i]));
  if (at.exercise_title == null && at.measurement_date != null || at.exercise_title == null && at.fat_percent != null) throw new Error('That is your measurements file. In Hevy, choose Export Workouts instead.');
  if (at.exercise_title == null || at.start_time == null || at.reps == null) throw new Error("This doesn't look like Hevy's workout export. In Hevy, choose Export Workouts and pick that file.");
  const out = new Map(); let skipped = 0;
  for (const r of rows) {
    const get = (k) => (at[k] == null ? '' : (r[at[k]] || '').trim());
    const num = (k) => { const v = get(k).replace(',', '.'); return v === '' || !Number.isFinite(+v) ? null : +v; };
    const date = parseDate(get('start_time')), title = get('exercise_title');
    if (!date || !title) { skipped++; continue; }
    const id = `${+date}|${get('title')}`;
    if (!out.has(id)) out.set(id, { id, title: get('title') || 'Workout', start_time: date.toISOString(), exercises: [] });
    const w = out.get(id), index = num('set_index'); let e = w.exercises[w.exercises.length - 1];
    // Set numbers restart at 0 when the same exercise is logged twice in a row.
    if (!e || e.title !== title || (index === 0 && e.sets.length)) w.exercises.push(e = { title, exercise_template_id: title, superset_id: num('superset_id'), sets: [] });
    const lb = num('weight_lbs') ?? num('weight_lb'), km = num('distance_km'), mi = num('distance_miles');
    e.sets.push({ type: get('set_type').toLowerCase().replace(/[\s_-]/g, '') || 'normal', weight_kg: num('weight_kg') ?? (lb == null ? null : lb * LB_KG), reps: num('reps'),
      distance_meters: num('distance_meters') ?? (km != null ? km * 1000 : mi != null ? mi * MILE : null), duration_seconds: num('duration_seconds') });
  }
  if (!out.size) throw new Error(skipped ? "We couldn't read the dates in this file. Tell us what one looks like and we'll add it." : 'This file has no workouts in it.');
  return { workouts: [...out.values()], skipped, lb: at.weight_kg == null && (at.weight_lbs != null || at.weight_lb != null) };
}

// A made-up lifter: 18 months of push/pull/legs, two past breaks, and 47 days off right now.
import { addDays } from './engine.js';
const SPLIT = {
  Push: [['Bench Press (Barbell)', 82.5, 6, 4], ['Overhead Press (Barbell)', 50, 6, 3], ['Incline Bench Press (Dumbbell)', 28, 9, 3], ['Triceps Pushdown', 30, 11, 3]],
  Pull: [['Deadlift (Barbell)', 140, 5, 3], ['Pull Up', null, 9, 3], ['Bent Over Row (Barbell)', 70, 8, 3], ['Bicep Curl (Dumbbell)', 14, 10, 3]],
  Legs: [['Squat (Barbell)', 110, 6, 4], ['Romanian Deadlift (Barbell)', 90, 8, 3], ['Leg Press (Machine)', 180, 10, 3], ['Plank', 'time', 60, 3]],
};
export function sampleWorkouts(now = new Date()) {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const breaks = [{ from: 392, to: 369, keep: 0.93, back: 14 }, { from: 246, to: 190, keep: 0.82, back: 33 }];
  const out = [], names = Object.keys(SPLIT);
  for (let ago = 545, k = 0; ago >= 47; ago--) {
    if (breaks.some((b) => ago < b.from && ago > b.to)) continue;
    const forced = ago === 47 || breaks.some((b) => ago === b.from || ago === b.to);
    if (!forced && ![0, 2, 4].includes((545 - ago) % 7)) continue;
    const name = names[k++ % 3], recent = breaks.filter((b) => ago <= b.to).pop();
    const base = 0.8 + 0.2 * (545 - ago) / 498;
    const dip = recent ? Math.min(1, recent.keep + (1 - recent.keep) * (recent.to - ago) / recent.back) : 1;
    const date = addDays(now, -ago); date.setHours(18, 5);
    out.push({ id: `s${ago}`, title: name, start_time: date.toISOString(), exercises: SPLIT[name].map(([title, kg, reps, sets]) => ({
      title, exercise_template_id: title, superset_id: null,
      sets: Array.from({ length: sets }, (_, i) => {
        const f = base * dip * (0.985 + rnd() * 0.03), step = /Dumbbell/.test(title) ? 2 : 2.5;
        if (kg === 'time') return { type: 'normal', duration_seconds: Math.round(reps * f / 5) * 5 };
        if (kg == null) return { type: 'normal', reps: Math.max(3, Math.round(reps * f) - (i > 1 ? 1 : 0)) };
        return { type: 'normal', weight_kg: Math.round(kg * f / step) * step, reps: reps - (i === sets - 1 && rnd() > 0.5 ? 1 : 0) };
      }) })) });
  }
  return out;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { workoutsFromCsv, parseDate } from '../public/csv.js';
const H = '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"\n';
test('reads workouts, quoted text and set types', () => {
  const { workouts: [w], skipped } = workoutsFromCsv(H + '"Push, A","28 Mar 2025, 17:29","28 Mar 2025, 18:35","a ""b""\nc","Bench Press (Barbell)",,"",0,"warmup",40,10,,,\n"Push, A","28 Mar 2025, 17:29","28 Mar 2025, 18:35","","Bench Press (Barbell)",,"",1,"normal",82.5,6,,,8\n"Push, A","28 Mar 2025, 17:29","","","Plank",,"",0,"normal",,,,60,\n');
  assert.equal(skipped, 0); assert.equal(w.title, 'Push, A'); assert.equal(w.exercises.length, 2);
  assert.deepEqual(w.exercises[0].sets.map((s) => [s.type, s.weight_kg, s.reps]), [['warmup', 40, 10], ['normal', 82.5, 6]]);
  assert.equal(w.exercises[1].sets[0].duration_seconds, 60); assert.equal(+new Date(w.start_time), +new Date(2025, 2, 28, 17, 29));
});
test('reads dates in several languages and styles', () => {
  const d = +new Date(2026, 11, 22, 18, 5);
  for (const s of ['22 Dec 2026, 18:05', '22 dic 2026, 18:05', '22 de des. 2026, 18:05', 'Dec 22, 2026, 6:05 PM', '2026-12-22 18:05:00', '22 déc. 2026, 18:05']) assert.equal(+parseDate(s), d, s);
  assert.equal(+parseDate('1 ago 2026, 07:00'), +new Date(2026, 7, 1, 7)); assert.equal(parseDate('nonsense'), null);
});
test('converts pounds and semicolons', () => {
  const r = workoutsFromCsv('title;start_time;exercise_title;set_index;set_type;weight_lbs;reps\nA;1 Jan 2026, 10:00;Squat;0;normal;225;5');
  assert.equal(r.lb, true); assert.ok(Math.abs(r.workouts[0].exercises[0].sets[0].weight_kg - 102.06) < 0.01);
});
test('explains the wrong file', () => {
  assert.throws(() => workoutsFromCsv('a,b\n1,2'), /Export Workouts/); assert.throws(() => workoutsFromCsv(H), /no workouts/);
});

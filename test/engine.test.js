import test from 'node:test';
import assert from 'node:assert/strict';
import { normalise, findBreaks, status, buildPlan, replay, toRoutine, roundLoad, addDays, normaliseRoutines, liftedByWeek, guessUnit, trainingWindow } from '../public/engine.js';
import { sampleWorkouts } from '../public/sample.js';
const now = new Date(2026, 11, 22, 12);
const ws = normalise(sampleWorkouts(now));
const w = (ago, kg, reps = 5, title = 'Bench Press (Barbell)') => ({ id: `${ago}`, title: 'A', start_time: addDays(now, -ago).toISOString(),
  exercises: ['a', 'b'].map((id) => ({ title, exercise_template_id: id, sets: [{ type: 'warmup', weight_kg: 300, reps: 5 }, { type: 'normal', weight_kg: kg, reps }] })) });
const block = (from, to, kg) => { const o = []; for (let a = from; a >= to; a -= 3) o.push(w(a, kg)); return o; };

test('sample: finds both breaks and the current one', () => {
  const s = status(ws, now);
  assert.equal(s.mode, 'away'); assert.equal(s.since, 47);
  assert.deepEqual(s.breaks.map((b) => b.days), [23, 56]);
  for (const b of s.breaks) { assert.ok(b.retained > 0.7 && b.retained < 1); assert.ok(b.backDays > 0); }
});
test('warm-ups are ignored and recovery is timed from the first day back', () => {
  const b = findBreaks(normalise([...block(130, 100, 100), w(70, 80), w(67, 90), w(60, 100)]), now)[0];
  assert.equal(b.days, 30); assert.ok(Math.abs(b.retained - 0.8) < 1e-9); assert.equal(b.backDays, 10);
});
test('a lift that never came back is reported as not back', () => {
  const b = findBreaks(normalise([...block(130, 100, 100), w(70, 60), w(60, 70)]), now)[0];
  assert.equal(b.backDays, null); assert.equal(b.followed, 70);
});
test('plan climbs to exactly normal and never above it', () => {
  for (const unit of ['kg', 'lb']) for (const reason of ['life', 'illness', 'injury']) {
    const p = buildPlan(ws, { breakStart: ws.at(-1).date, returnDate: now, reason, unit, past: findBreaks(ws, now) });
    p.weeks.slice(1).forEach((x, i) => assert.ok(x.share > p.weeks[i].share));
    assert.equal(p.weeks.at(-1).share, 1);
    for (const wk of p.weeks) for (const s of wk.sessions) for (const e of s.exercises) { if (e.kg) assert.ok(e.kg <= e.normal.kg); assert.ok(e.sets <= e.normal.sets); }
    for (const e of p.weeks.at(-1).sessions.flatMap((s) => s.exercises)) assert.equal(e.kg, e.normal.kg);
  }
});
test('longer breaks and injuries start lighter', () => {
  const go = (d, reason) => buildPlan(ws, { breakStart: ws.at(-1).date, returnDate: addDays(ws.at(-1).date, d), reason }).pace.start;
  assert.ok(go(14, 'life') > go(60, 'life')); assert.ok(go(60, 'life') > go(60, 'injury'));
});
test('feedback changes the following weeks', () => {
  const go = (feel) => buildPlan(ws, { breakStart: ws.at(-1).date, returnDate: now, feel }).weeks;
  assert.equal(go(['hard'])[1].share, go(['hard'])[0].share);
  assert.ok(go(['easy'])[1].share > go([])[1].share);
  assert.ok(go(['pain'])[1].share < go(['pain'])[0].share);
  assert.ok(go(['right', 'hard', 'pain']).length <= 26);
});
test('replay does not see the future', () => {
  const b = findBreaks(ws, now)[1], a = replay(ws, b, { unit: 'kg' }).plan;
  const c = replay(ws.filter((x) => x.date <= b.start), b, { unit: 'kg' }).plan;
  assert.deepEqual(a.weeks, c.weeks); assert.deepEqual(a.pace.like.map((x) => x.days), []);
});
test('just back: the original plan is filled in from logged workouts', () => {
  const xs = normalise([...block(130, 50, 100), w(10, 80), w(7, 82), w(3, 85)]), s = status(xs, now);
  assert.equal(s.mode, 'returning');
  const done = liftedByWeek(xs, s.current.end, now);
  assert.equal(done.length, 2); assert.equal(done[0].a.kg, 82); assert.equal(done[1].a.kg, 85);
  const p = buildPlan(xs, { breakStart: s.current.start, returnDate: s.current.end, done });
  assert.ok(Math.abs(p.weeks[1].did - 0.85) < 1e-9); assert.ok(p.weeks[2].share > 0.85);
});
const plan = (o) => buildPlan(ws, { breakStart: ws.at(-1).date, returnDate: now, ...o });
const lift = (f) => Object.fromEntries(plan({}).weeks[0].sessions.flatMap((s) => s.exercises).map((e) => [e.id, f(e)]));
test('doing more than asked moves the plan up and shortens it; doing less does the opposite', () => {
  const base = plan({}), step = base.weeks[1].share - base.weeks[0].share;
  const at = (x) => lift((e) => ({ kg: e.normal.kg && e.normal.kg * x, reps: e.normal.kg ? e.normal.reps : e.normal.reps && Math.round(e.normal.reps * x), seconds: e.normal.seconds * x }));
  const up = plan({ done: [at(0.92)] }), down = plan({ done: [at(0.6)] });
  assert.ok(Math.abs(up.weeks[0].did - 0.92) < 0.01); assert.ok(Math.abs(up.weeks[1].share - Math.min(1, 0.92 + step)) < 0.01);
  assert.ok(up.weeks.length < base.weeks.length); assert.ok(down.weeks.length > base.weeks.length); assert.ok(down.weeks[1].share < base.weeks[1].share);
  assert.equal(up.weeks.at(-1).share, 1);
});
test('doing exactly what was asked changes nothing, despite plate rounding', () => {
  const asked = lift((e) => ({ kg: e.kg, reps: e.reps, seconds: e.seconds })), a = plan({ done: [asked] }), b = plan({});
  assert.deepEqual(a.weeks.map((x) => x.share.toFixed(6)), b.weeks.map((x) => x.share.toFixed(6)));
  assert.deepEqual(a.weeks[1].sessions[0].exercises.map((e) => e.kg), b.weeks[1].sessions[0].exercises.map((e) => e.kg));
});
test('each lift is replanned on its own', () => {
  const asked = lift((e) => ({ kg: e.kg, reps: e.reps, seconds: e.seconds })), id = 'Bench Press (Barbell)', find = (p, i) => p.weeks[i].sessions.flatMap((s) => s.exercises).find((e) => e.id === id);
  const p = plan({ done: [{ ...asked, [id]: { kg: 50, reps: 6 } }] }), b = plan({});
  assert.ok(find(p, 1).kg < find(b, 1).kg); assert.equal(p.weeks[1].share.toFixed(6), b.weeks[1].share.toFixed(6));
  assert.ok(p.weeks.length > b.weeks.length); assert.equal(find(p, p.weeks.length - 1).kg, find(p, 0).normal.kg);
});
test('a missed week holds the plan', () => {
  const p = plan({ done: [null] }); assert.equal(p.weeks[1].share, p.weeks[0].share); assert.equal(p.weeks.length, plan({}).weeks.length + 1);
});
test('reaching normal in week 1 still asks for one confirming week', () => {
  const p = plan({ done: [lift((e) => e.normal)] }); assert.equal(p.weeks.length, 2); assert.equal(p.weeks[1].share, 1);
});
test('odd data does not crash', () => {
  assert.equal(status([], now).mode, 'empty');
  const one = normalise([w(20, null, null, 'Assisted Pull Up'), { start_time: 'nope' }, { start_time: now.toISOString(), exercises: [] }]);
  assert.equal(one.length, 1);
  const p = buildPlan(one, { breakStart: one[0].date, returnDate: now });
  assert.ok(p.weeks.length >= 2); assert.ok(toRoutine(p.weeks[0].sessions[0], p.weeks[0]).exercises[0].sets.length);
});
test('loads round down to real plates', () => {
  assert.equal(roundLoad(63.9, 80, 'Bench Press (Barbell)', 'kg'), 62.5);
  assert.equal(roundLoad(15, 80, 'Bench Press (Barbell)', 'kg'), 20);
  assert.equal(roundLoad(13, 16, 'Curl (Dumbbell)', 'kg'), 12);
});
test('chosen routines replace the usual sessions, with targets from logs, older logs, then the routine', () => {
  const xs = normalise([w(300, 60, 5, 'Row (Barbell)'), ...block(130, 50, 100)].map((x, i) => (i ? x : { ...x, exercises: [{ ...x.exercises[0], exercise_template_id: 'old' }] })));
  const [r] = normaliseRoutines([{ id: 'r1', title: 'Mine', exercises: ['a', 'old', 'new'].map((id) => ({ title: id, exercise_template_id: id, sets: [{ type: 'warmup', weight_kg: 5, reps: 5 }, { type: 'normal', weight_kg: 40, reps: null, rep_range: { start: 8, end: 12 } }] })) }]);
  const p = buildPlan(xs, { breakStart: xs.at(-1).date, returnDate: now, chosen: [r] }), [s] = p.weeks[0].sessions;
  assert.equal(p.weeks[0].sessions.length, 1); assert.equal(s.title, 'Mine');
  assert.deepEqual(s.exercises.map((e) => [e.normal.from, e.normal.kg, e.normal.reps]), [['recent', 100, 5], ['older', 60, 5], ['routine', 40, 8]]);
});
const D = 'Deadlift (Barbell)', ids = [...new Set(plan({}).weeks[0].sessions.flatMap((s) => s.exercises.map((e) => e.id)))];
const kgOf = (p, i, id) => p.weeks[i].sessions.flatMap((s) => s.exercises).find((e) => e.id === id).kg;
test('one small lift cannot move the others, and unlogged lifts wait', () => {
  const curl = { 'Bicep Curl (Dumbbell)': { kg: 14, reps: 10 } }, p = plan({ done: [curl, curl] });
  assert.equal(kgOf(p, 1, D), kgOf(p, 0, D)); assert.equal(kgOf(p, 2, D), kgOf(p, 0, D)); assert.ok(kgOf(p, 3, D) > kgOf(p, 0, D));
  assert.equal(p.weeks[0].logged, 1); assert.equal(p.weeks[0].total, ids.length);
});
test('a typo far above normal does not raise the weight', () => {
  const p = plan({ done: [{ [D]: { kg: 1400, reps: 5 } }] }), asked = plan({ done: [{ [D]: { kg: kgOf(plan({}), 0, D), reps: 5 } }] });
  assert.equal(kgOf(p, 1, D), kgOf(asked, 1, D));
});
test('after pain the plan climbs one step from the lighter week', () => {
  const p = plan({ feel: ['pain'] }), [a, b, c] = p.weeks.map((w) => w.share);
  assert.ok(Math.abs(b - 0.9 * a) < 1e-9); assert.ok(c > b && c < a + 0.01);
});
test('a lift left out never holds the plan back', () => {
  const rest = lift((e) => ({ kg: e.kg, reps: e.reps, seconds: e.seconds })); delete rest[D];
  assert.equal(plan({ done: [rest], out: new Set([D]) }).weeks.length, plan({}).weeks.length); assert.ok(plan({ done: [rest] }).weeks.length > plan({}).weeks.length);
});
test('comebacks that never recovered are counted and never shorten the plan', () => {
  const like = (backDays) => ({ days: 47, lifts: [1, 2], retained: 0.8, backDays }), base = plan({}).pace.weeks;
  const p = plan({ past: [like(null), like(null), like(3)] }).pace;
  assert.equal(p.backDays, null); assert.equal(p.recovered, 1); assert.ok(p.weeks >= base);
});
test('a run does not end a break, and recent time off does not hide usual sessions', () => {
  const run = { id: 'run', title: 'Run', start_time: addDays(now, -20).toISOString(), exercises: [{ title: 'Running', exercise_template_id: 'run', sets: [{ type: 'normal', duration_seconds: 1700 }] }] };
  const s = status(normalise([...block(130, 60, 100), run]), now); assert.equal(s.mode, 'away'); assert.ok(s.since >= 58);
  const xs = normalise([...sampleWorkouts(now), w(2, 80)]), t = trainingWindow(xs, now); assert.ok(t.ws.length > 15);
});
test('normal is a set that was really done, and pounds are recognised', () => {
  const xs = normalise([w(9, 100, 3), w(6, 80, 8), w(3, 90, 5)]), n = buildPlan(xs, { breakStart: xs.at(-1).date, returnDate: now }).weeks[0].sessions[0].exercises[0].normal;
  assert.ok([[100, 3], [80, 8], [90, 5]].some(([k, r]) => k === n.kg && r === n.reps));
  assert.equal(guessUnit(normalise([185, 190, 145].map((x, i) => w(i + 1, x * 0.45359237)))), 'lb'); assert.equal(guessUnit(xs), 'kg');
});

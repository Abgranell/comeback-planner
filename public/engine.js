// Comeback Planner engine. Pure functions: workouts in, breaks and a plan out.
// Every number shown in the app comes from here, so every rule of thumb is named here.

const DAY = 86400000;
export const RULES = {
  breakDays: 14, // shortest gap that counts as a break
  lookbackDays: 56, // "your normal" is read from this window before the break
  firstBackDays: 28, // a lift must reappear this soon to count as "first session back"
  backAt: 0.97, // a lift is "back" at 97% of its old estimated max
  maxReps: 12, // estimated max is unreliable above this
  // Cautious starting points [days off, share of your normal weight]. A rule of thumb, not a study result.
  start: [[7, 0.97], [14, 0.92], [28, 0.85], [56, 0.78], [112, 0.68], [182, 0.6], [365, 0.5]],
  reason: { life: 0, holiday: 0, illness: -0.05, injury: -0.1 },
};

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const midnight = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const daysBetween = (a, b) => Math.round((midnight(b) - midnight(a)) / DAY);
export const addDays = (d, n) => { const x = midnight(d); x.setDate(x.getDate() + n); return x; };

const isWorking = (s) => s.type !== 'warmup' && s.type !== 'dropset';
const isAssisted = (title) => /assist|asistid/i.test(title || '');
export const e1rm = (kg, reps) => (reps === 1 ? kg : kg * (1 + reps / 30)); // Epley

export function normalise(raw) {
  return raw
    .filter((w) => w && w.start_time && !Number.isNaN(+new Date(w.start_time)))
    .map((w) => ({
      id: w.id, routineId: w.routine_id || null, title: (w.title || 'Workout').replace(/^Comeback week \d+: /, ''), date: new Date(w.start_time),
      exercises: (w.exercises || []).map((e) => ({
        id: e.exercise_template_id || e.title, title: e.title || 'Exercise',
        superset: e.superset_id ?? null, sets: (e.sets || []).filter(isWorking),
      })).filter((e) => e.sets.length),
    }))
    .filter((w) => w.exercises.length)
    .sort((a, b) => a.date - b.date);
}

// Best estimated max for one exercise in one workout, or null when it can't be estimated.
function sessionMax(ex) {
  if (isAssisted(ex.title)) return null;
  const xs = ex.sets.filter((s) => s.weight_kg > 0 && s.reps >= 1 && s.reps <= RULES.maxReps)
    .map((s) => e1rm(s.weight_kg, s.reps));
  return xs.length ? Math.max(...xs) : null;
}

function maxesByLift(workouts) {
  const out = new Map();
  for (const w of workouts) for (const e of w.exercises) {
    const v = sessionMax(e);
    if (v == null) continue;
    if (!out.has(e.id)) out.set(e.id, { id: e.id, title: e.title, points: [] });
    out.get(e.id).points.push({ date: w.date, v });
  }
  return out;
}

export function breakThreshold(ws) {
  const gaps = ws.slice(1).map((w, i) => daysBetween(ws[i].date, w.date)).filter((g) => g > 0);
  return Math.max(RULES.breakDays, Math.round(3 * (median(gaps) || 0)));
}

// Every past gap long enough to be a break, with what happened to each lift afterwards.
export function findBreaks(ws, now = new Date()) {
  const min = breakThreshold(ws), gaps = [];
  for (let i = 1; i < ws.length; i++) {
    const days = daysBetween(ws[i - 1].date, ws[i].date);
    if (days >= min) gaps.push({ start: ws[i - 1].date, end: ws[i].date, days });
  }
  return gaps.map((g, i) => {
    const until = gaps[i + 1]?.start || now;
    const pre = maxesByLift(ws.filter((w) => w.date <= g.start && daysBetween(w.date, g.start) <= RULES.lookbackDays));
    const post = maxesByLift(ws.filter((w) => w.date >= g.end && w.date <= until));
    const lifts = [];
    for (const [id, p] of pre) {
      const after = post.get(id)?.points;
      if (p.points.length < 2 || !after || daysBetween(g.end, after[0].date) > RULES.firstBackDays) continue;
      const old = median(p.points.map((x) => x.v).sort((a, b) => b - a).slice(0, 3));
      const hit = after.findIndex((x) => x.v >= old * RULES.backAt);
      lifts.push({ id, title: p.title, old, retained: after[0].v / old,
        backDays: hit < 0 ? null : daysBetween(g.end, after[hit].date),
        after: after.map((x) => ({ day: daysBetween(g.end, x.date), share: x.v / old })) });
    }
    const curve = [];
    for (let wk = 0; wk < 16; wk++) {
      const xs = lifts.map((l) => l.after.filter((a) => a.day >= wk * 7 && a.day < wk * 7 + 7).map((a) => a.share))
        .filter((a) => a.length).map((a) => Math.max(...a));
      if (xs.length >= 2) curve.push({ week: wk + 1, share: median(xs), n: xs.length });
    }
    // Lifts that never got back count as "infinitely long", so they can't flatter the median.
    const back = lifts.length ? median(lifts.map((l) => l.backDays ?? Infinity)) : null;
    return { ...g, until, lifts, curve, followed: daysBetween(g.end, until),
      retained: lifts.length ? median(lifts.map((l) => l.retained)) : null,
      backDays: Number.isFinite(back) ? back : null };
  });
}

export function status(ws, now = new Date()) {
  if (!ws.length) return { mode: 'empty' };
  const breaks = findBreaks(ws, now), last = ws[ws.length - 1].date, since = daysBetween(last, now);
  if (since >= breakThreshold(ws)) return { mode: 'away', since, breaks };
  const b = breaks[breaks.length - 1];
  const ago = b && daysBetween(b.end, now), level = b?.curve.length ? b.curve[b.curve.length - 1].share : 1;
  if (b && (ago <= 42 || (ago <= 84 && level < RULES.backAt)))
    return { mode: 'returning', since, breaks, current: b };
  return { mode: 'steady', since, breaks };
}

function interpolate(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) if (x <= table[i][0]) {
    const [x0, y0] = table[i - 1], [x1, y1] = table[i];
    return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return table[table.length - 1][1];
}

export function choosePace(days, reason, past) {
  const base = interpolate(RULES.start, days);
  const like = past.filter((b) => b.lifts.length >= 2 && b.days >= days / 2 && b.days <= days * 2);
  const kept = median(like.map((b) => b.retained));
  let start = base;
  if (kept != null) start = clamp((base + kept - 0.05) / 2, base - 0.1, base + 0.08);
  start = clamp(start + (RULES.reason[reason] ?? 0), 0.4, 0.97);

  let weeks = clamp(Math.round(days / 14) + 1, 2, 10);
  const timed = like.filter((b) => b.backDays != null).map((b) => Math.max(1, Math.ceil(b.backDays / 7)));
  if (timed.length) weeks = clamp(Math.round((weeks + median(timed)) / 2), 2, 12);
  if (reason === 'injury') weeks += 2;
  return { start, weeks, base, like, kept, backDays: median(like.filter((b) => b.backDays != null).map((b) => b.backDays)) };
}

const jaccard = (a, b) => { const n = [...a].filter((x) => b.has(x)).length; return n / (a.size + b.size - n); };

// Logged workouts grouped by shared exercises (titles are often generic), newest first.
export function groupSessions(ws, breakStart, days = RULES.lookbackDays) {
  const groups = [];
  for (const w of ws.filter((x) => x.date <= breakStart && daysBetween(x.date, breakStart) <= days).reverse()) {
    const ids = new Set(w.exercises.map((e) => e.id));
    const g = groups.find((x) => jaccard(x.ids, ids) >= 0.5);
    if (g) g.count++; else groups.push({ ids, count: 1, workout: w });
  }
  return groups;
}
export const sameSession = (a, b) => jaccard(new Set(a), new Set(b)) >= 0.5;

export function normaliseRoutines(raw) {
  return raw.map((r) => ({ id: r.id, title: r.title || 'Routine',
    exercises: (r.exercises || []).map((e) => ({ id: e.exercise_template_id || e.title, title: e.title || 'Exercise', superset: e.superset_id ?? null,
      sets: (e.sets || []).filter(isWorking).map((x) => ({ ...x, reps: x.reps ?? x.rep_range?.start ?? null })) })).filter((e) => e.sets.length) }))
    .filter((r) => r.exercises.length);
}

// Your normal for one exercise: recent sessions first, then older ones, then the routine's own targets.
function normalFor(ex, win, known) {
  const find = (list) => list.flatMap((w) => w.exercises.filter((e) => e.id === ex.id)).slice(-6);
  let from = 'recent', seen = find(win);
  if (!seen.length) { from = 'older'; seen = find(known); }
  if (!seen.length) { from = 'routine'; seen = [ex]; }
  const tops = seen.map((e) => e.sets.reduce((t, x) => ((x.weight_kg || 0) > (t.weight_kg || 0) ? x : t)));
  const pick = (k) => median(tops.map((t) => t[k]).filter((v) => v > 0));
  return { from, kg: pick('weight_kg'), reps: Math.round(pick('reps') || 0) || null,
    seconds: pick('duration_seconds'), meters: pick('distance_meters'), metric: pick('custom_metric'),
    sets: Math.round(median(seen.map((e) => e.sets.length))) };
}

// The sessions to plan: the ones chosen, or else the ones you rotated through before the break.
export function usualSessions(ws, breakStart, chosen = null) {
  const known = ws.filter((w) => w.date <= breakStart);
  const win = known.filter((w) => daysBetween(w.date, breakStart) <= RULES.lookbackDays);
  const span = Math.max(7, daysBetween(win[0].date, breakStart) + 1);
  const perWeek = clamp(Math.round(win.length / (span / 7)), 1, 7);
  const sessions = chosen?.length ? chosen : groupSessions(ws, breakStart).sort((a, b) => b.count - a.count).slice(0, Math.min(4, perWeek))
    .sort((a, b) => a.workout.date - b.workout.date).map((g) => g.workout);
  const normal = new Map();
  for (const s of sessions) for (const ex of s.exercises) if (!normal.has(ex.id)) normal.set(ex.id, normalFor(ex, win, known));
  return { sessions, normal, perWeek };
}

const LB = 0.45359237;
export const BARBELL = /barbell|\(barra\)|langhantel|\(barre\)|bilanciere/i;
const DUMBBELL = /dumbbell|mancuerna|kurzhantel|halt[èe]re|manubri|\(halter/i;
export function roundLoad(kg, normalKg, title, unit) {
  const dumbbell = DUMBBELL.test(title), bar = BARBELL.test(title);
  const step = unit === 'lb' ? 5 * LB : dumbbell ? 2 : 2.5;
  const floor = bar ? (unit === 'lb' ? 45 * LB : 20) : step;
  return Math.min(normalKg, Math.max(floor, Math.floor(kg / step + 1e-6) * step));
}

function prescribe(ex, n, share, setShare, unit) {
  const sets = Math.min(n.sets, Math.max(n.sets >= 3 ? 2 : 1, Math.round(n.sets * setShare)));
  const out = { id: ex.id, title: ex.title, superset: ex.superset, normal: n, sets,
    kg: n.kg, reps: n.reps, seconds: n.seconds, meters: n.meters, metric: n.metric };
  if (share >= 0.999) return out;
  if (n.kg && n.reps && !isAssisted(ex.title)) out.kg = roundLoad(n.kg * share, n.kg, ex.title, unit);
  else if (n.reps) out.reps = Math.max(1, Math.round(n.reps * share));
  else if (n.seconds) out.seconds = Math.max(5, Math.round(n.seconds * share / 5) * 5);
  if (!n.reps && n.meters) out.meters = Math.max(1, Math.round(n.meters * share));
  return out;
}

// The set that counts: the strongest one by estimated max, or the longest when there is no weight.
export function topSet(sets) {
  const score = (s) => (s.weight_kg > 0 && s.reps > 0 ? 1e6 + s.weight_kg * (1 + Math.min(s.reps, RULES.maxReps) / 30) : (s.reps || 0) * 1e3 + (s.duration_seconds || 0));
  const s = sets.reduce((t, x) => (score(x) > score(t) ? x : t));
  return { kg: s.weight_kg > 0 ? s.weight_kg : null, reps: s.reps || null, seconds: s.duration_seconds || null };
}

// What was lifted in each week since `from`: [{ exerciseId: set }]. A finished week with nothing in it is null.
export function liftedByWeek(ws, from, now) {
  const out = Array.from({ length: Math.floor(daysBetween(from, now) / 7) + 1 }, () => ({}));
  for (const w of ws) {
    const i = Math.floor(daysBetween(from, w.date) / 7);
    if (w.date < from || !out[i]) continue;
    for (const e of w.exercises) (out[i][e.id] ||= []).push(...e.sets);
  }
  return out.map((o, i) => (!Object.keys(o).length && i < out.length - 1 ? null : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, topSet(v)]))));
}

// The share of your normal that a set was worth. More reps than asked count too.
export function achieved(set, ex, asked = 0) {
  const n = ex.normal, est = (kg, reps) => kg * (1 + Math.min(reps, Math.max(RULES.maxReps, n.reps)) / 30);
  let share = null, met = false;
  if (n.kg && n.reps && !isAssisted(ex.title)) {
    if (set.kg > 0 && set.reps > 0) { share = est(set.kg, set.reps) / est(n.kg, n.reps); met = set.kg >= ex.kg - 0.05 && set.reps >= ex.reps; }
  } else if (n.reps) { if (set.reps > 0) { share = set.reps / n.reps; met = set.reps >= ex.reps; } }
  else if (n.seconds && set.seconds > 0) { share = set.seconds / n.seconds; met = set.seconds >= ex.seconds; }
  if (share == null) return null;
  return clamp(met ? Math.max(share, asked) : share, 0.4, 1); // plates round down, so doing what was asked counts as the full share
}

export function buildPlan(ws, { breakStart, returnDate, reason = 'life', unit = 'kg', feel = [], done = [], past = [], chosen = null }) {
  const days = daysBetween(breakStart, returnDate);
  const pace = choosePace(days, reason, past);
  const { sessions, normal, perWeek } = usualSessions(ws, breakStart, chosen);
  const last = pace.weeks - 1, weeks = [], lifts = new Map(); // lifts: own progress, once a lift has a result
  const shareAt = (stage) => pace.start + (1 - pace.start) * stage / last;
  const stageAt = (share) => Math.min(last, (share - pace.start) / (1 - pace.start) * last);
  const full = (min) => stage >= min && [...lifts.values()].every((x) => x >= min);
  let stage = 0;
  for (let i = 0; i < 26; i++) {
    const t = clamp(stage / last, 0, 1), sore = feel[i - 1] === 'pain', ease = sore ? 0.9 : 1, askedFull = full(last - 1e-9);
    const share = shareAt(stage) * ease, setShare = Math.min(1, 0.6 + 0.8 * t);
    const week = { index: i, date: addDays(returnDate, i * 7), share, sore, left: Math.round(4 - 2 * t),
      days: Math.max(1, Math.min(perWeek, Math.ceil(perWeek * (0.67 + 0.66 * t)))),
      sessions: sessions.map((s) => ({ id: s.id, routineId: s.routineId, title: s.title, exercises: s.exercises.map((e) => {
        const own = shareAt(lifts.get(e.id) ?? stage) * ease;
        return { ...prescribe(e, normal.get(e.id), own, setShare, unit), share: own };
      }) })) };
    weeks.push(week);
    if (done[i]) {
      const got = new Map();
      for (const e of week.sessions.flatMap((s) => s.exercises)) {
        const x = done[i][e.id] && achieved(done[i][e.id], e, e.share);
        if (x != null && x !== false) got.set(e.id, x);
      }
      if (got.size) {
        week.did = median([...got.values()]); week.lifted = done[i];
        for (const [id, x] of got) lifts.set(id, stageAt(x));
        stage = stageAt(week.did);
      }
    }
    if (askedFull && !sore && full(stageAt(RULES.backAt)) && feel[i] !== 'pain' && feel[i] !== 'hard') break;
    // Next week is one step up from what you did. A week without training holds.
    const step = { easy: 2, hard: 0, pain: -1, right: 1 }[feel[i]] ?? (done[i] === null ? 0 : 1);
    const move = (x) => clamp(x + step, Math.min(0, x), last);
    stage = move(stage);
    for (const [id, x] of lifts) lifts.set(id, move(x));
  }
  return { days, pace, perWeek, weeks, returnDate };
}

// Replay: the plan uses only what was known before the break, then we look at what really happened.
export function replay(ws, brk, opts) {
  const known = ws.filter((w) => w.date <= brk.start);
  const plan = buildPlan(known, { ...opts, chosen: null, done: [], breakStart: brk.start, returnDate: brk.end, past: findBreaks(known, brk.start) });
  const actual = new Map();
  for (const w of ws) {
    if (w.date < brk.end || daysBetween(brk.end, w.date) >= 7) continue;
    for (const e of w.exercises) if (!actual.has(e.id)) {
      const top = e.sets.reduce((t, x) => ((x.weight_kg || 0) > (t.weight_kg || 0) ? x : t));
      actual.set(e.id, { kg: top.weight_kg, reps: top.reps, seconds: top.duration_seconds, meters: top.distance_meters });
    }
  }
  return { plan, actual };
}

export function toRoutine(session, week, excluded = new Set()) {
  return {
    title: `Comeback week ${week.index + 1}: ${session.title}`.slice(0, 100),
    notes: `About ${Math.round(week.share * 100)}% of your normal. Stop each set with about ${week.left} reps left. Add your own warm-up sets.`,
    exercises: session.exercises.filter((e) => !excluded.has(e.id)).map((e) => ({
      exercise_template_id: e.id, superset_id: e.superset, notes: null,
      sets: Array.from({ length: e.sets }, () => ({ type: 'normal',
        weight_kg: e.kg == null ? null : Math.round(e.kg * 100) / 100, reps: e.reps ?? null,
        distance_meters: e.meters ?? null, duration_seconds: e.seconds ?? null, custom_metric: e.metric ?? null })),
    })),
  };
}

import { normalise, status, findBreaks, buildPlan, replay, toRoutine, daysBetween, addDays, BARBELL, groupSessions, sameSession, normaliseRoutines, liftedByWeek, topSet, guessUnit, worth } from './engine.js';
import { sampleWorkouts } from './sample.js';
import { workoutsFromCsv } from './csv.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const preview = document.documentElement.hasAttribute('data-preview');
const SITE = 'https://comeback-planner.abgvilatzara.workers.dev';
const PAGES = 60, FEEL = { easy: 'Easy', right: 'About right', hard: 'Too hard', pain: 'Something hurt' };
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(`comeback:${k}`)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(`comeback:${k}`, JSON.stringify(v)); } catch {} },
  // Everything that came from the Hevy connection. An export the person loaded themselves is left alone.
  forgetHevy() { try { for (const k of Object.keys(localStorage)) if (/^comeback:(plan:hevy:|picks:hevy$|routines$)/.test(k)) localStorage.removeItem(k); } catch {} },
};
const S = { ws: [], sample: true, week: 0, feel: [], out: new Set(), view: null, ready: false, capped: false, routines: [], routineError: '', picks: null, edits: [], auto: [], raw: [], pages: new Map(), ours: new Map(), hevyIds: null, connected: false, mine: null, saving: false };

const fmtDate = (d, year) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) });
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const load = (kg) => ($('unit').value === 'lb' ? `${Math.round(kg / 0.45359237)} lb` : `${Math.round(kg * 100) / 100} kg`);
const dose = (e) => [e.kg && load(e.kg), e.reps && (e.kg ? `× ${e.reps}` : many(e.reps, 'rep')), !e.reps && e.seconds && `${e.seconds} s`, !e.reps && e.meters && `${Math.round(e.meters)} m`].filter(Boolean).join(' ') || 'As usual';
const notice = (text) => { $('notice').hidden = !text; $('notice').textContent = text || ''; };

async function api(path, method = 'GET', body) {
  const r = await fetch(`/api/${path}`, { method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Comeback': '1' }, body: body && JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: r.status, wait: Number(r.headers.get('Retry-After')) || 0 });
  return data;
}

const sleep = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
// Reads are safe to repeat, so a brief failure or a busy signal gets a few more tries.
async function get(path) {
  for (let n = 0; ; n++) {
    try { return await api(path); } catch (e) {
      if ((e.status && e.status !== 429 && e.status < 500) || n === 3) throw e;
      $('summary').textContent = 'Hevy is busy. Trying again in a moment.';
      await sleep(Math.min(20, e.wait || 1.5 * 2 ** n) * 1000);
    }
  }
}

// Pages already read are kept, so trying again carries on from where it stopped.
async function fetchWorkouts() {
  if (!S.pages.has(1)) S.pages.set(1, await get('workouts?page=1'));
  const count = S.pages.get(1).page_count, total = Math.min(PAGES, count), todo = [];
  S.capped = count > PAGES;
  for (let p = 2; p <= total; p++) if (!S.pages.has(p)) todo.push(p);
  let stop = false;
  const show = () => { $('progress').value = S.pages.size / total; $('summary').textContent = `Reading your workouts: ${Math.round(S.pages.size / total * 100)}%`; };
  const worker = async () => { while (todo.length && !stop) {
    const p = todo.shift();
    try { S.pages.set(p, await get(`workouts?page=${p}`)); show(); } catch (e) { stop = true; throw e; }
  } };
  show(); await Promise.all([worker(), worker(), worker()]);
  return [...new Map([...S.pages.values()].flatMap((p) => p.workouts).map((w) => [w.id, w])).values()];
}

// Saved routines are optional: without them, the picker still offers logged workouts.
async function fetchRoutines() {
  try {
    const all = [];
    for (let p = 1, n = 1; p <= Math.min(n, 20); p++) { const r = await get(`routines?page=${p}`); n = r.page_count; all.push(...r.routines); }
    const saved = new Set(Object.values(store.get('routines') || {})), clean = (t) => t.replace(/^Comeback week \d+: /, '');
    const isOurs = (r) => saved.has(r.id) || /^Comeback week \d/.test(r.title);
    S.hevyIds = new Set(all.map((r) => r.id)); S.ours = new Map(all.filter(isOurs).map((r) => [clean(r.title), r.id]));
    S.routines = normaliseRoutines(all.filter((r) => !isOurs(r)));
  } catch (e) { S.routines = []; S.routineError = e.message; }
}

// What can go in the plan: saved routines, then logged workouts that don't come from one of them.
function choices(breakStart) {
  const saved = S.routines.map((r) => ({ key: `r:${r.id}`, ids: r.exercises.map((e) => e.id), title: r.title, exercises: r.exercises, saved: true }));
  const known = new Set(S.routines.map((r) => r.id));
  const logged = groupSessions(S.ws, breakStart, 365).filter((g) => !known.has(g.workout.routineId)).slice(0, 15)
    .map((g) => ({ key: `w:${g.workout.id}`, ids: [...g.ids], title: g.workout.title, exercises: g.workout.exercises, count: g.count, last: g.workout.date }));
  return [...saved, ...logged];
}
// Logged workouts are matched by their exercises, so a pick survives logging the session again.
function chosenSessions(breakStart) {
  if (!S.picks?.length) return null;
  const all = choices(breakStart), out = [];
  for (const p of S.picks) { const c = all.find((x) => x.key === p.key) || (p.key[0] === 'w' && all.find((x) => !x.saved && sameSession(x.ids, p.ids))); if (c && !out.includes(c)) out.push(c); }
  return out.length ? out : null;
}

function pickRoutines() {
  const { plan } = S.view, all = choices(S.pickFrom), current = chosenSessions(S.pickFrom);
  const on = new Set(current ? current.map((c) => c.key) : plan.weeks[0].sessions.map((s) => all.find((c) => c.key === `w:${s.id}` || c.key === `r:${s.routineId}`)?.key));
  const row = (c) => `<label class="pick"><input type="checkbox" value="${esc(c.key)}"${on.has(c.key) ? ' checked' : ''}><span><b>${esc(c.title)}</b><small>${esc(c.exercises.map((e) => e.title).join(', '))}</small>${c.saved ? '' : `<small>Logged ${many(c.count, 'time')}, last on ${fmtDate(c.last, 1)}</small>`}</span></label>`;
  const saved = all.filter((c) => c.saved), logged = all.filter((c) => !c.saved);
  openDialog(`<h2>Choose your routines</h2><p>The plan will use only the ones you tick.</p>${S.routineError ? `<p>Your saved routines couldn't be loaded. ${esc(S.routineError)}</p>` : ''}${saved.length ? `<h3>Saved in Hevy</h3>${saved.map(row).join('')}` : ''}${logged.length ? `<h3>${saved.length ? 'Other workouts you logged' : 'Workouts you logged'}</h3>${logged.map(row).join('')}` : ''}<p id="pickState" role="status"></p><div class="actions stick"><button id="usePicks" class="primary">Use these</button><button id="autoPicks">Choose for me</button><button data-close>Cancel</button></div>`);
  const boxes = [...$('dialogBody').querySelectorAll('.pick input')];
  const count = () => { const n = boxes.filter((b) => b.checked).length; $('usePicks').disabled = !n; $('pickState').textContent = n ? `${n} selected.${n > 4 ? ' A free Hevy account may not have room to save more than four routines.' : ''}` : 'Tick at least one.'; };
  boxes.forEach((b) => { b.onchange = count; }); count();
  const apply = (picks) => { S.picks = picks; store.set(`picks:${S.source}`, picks); $('dialog').close(); compute(); };
  $('usePicks').onclick = () => apply(all.filter((c) => boxes.some((b) => b.checked && b.value === c.key)).map(({ key, ids }) => ({ key, ids })));
  $('autoPicks').onclick = () => apply(null);
}

// Hevy's terms ask us to say what we read, why and who receives it before the person connects.
function askConnect() {
  openDialog(`<h2>Connect your Hevy account</h2><p>Comeback Planner will ask Hevy for two permissions:</p>
    <ul><li><b>Read your workouts,</b> to find your past breaks and build your plan.</li><li><b>Read and change your routines,</b> to plan with the ones you use and save your comeback weeks. Nothing is saved until you confirm it.</li></ul>
    <p>Your training passes through our server, hosted by Cloudflare, to this browser. We keep no copy on the server. You can disconnect at any time.</p>
    <p class="small">For Hevy users aged 16 or over. Not made by or affiliated with Hevy. <a href="privacy.html" style="color:inherit">Privacy policy</a></p>
    <div class="actions"><a class="button primary" href="/auth/login">Continue to Hevy</a><button data-close>Cancel</button></div>`);
}
function askDisconnect() {
  openDialog(`<h2>Disconnect Hevy?</h2><p>This removes your Hevy connection from this browser, along with what you entered for your plan: weights, choices and how each week felt. Routines you saved stay in your Hevy account.</p>
    <p id="outState" role="status"></p><div class="actions"><button id="confirmOut" class="primary">Disconnect</button><button data-close>Cancel</button></div>`);
  $('confirmOut').onclick = async () => {
    $('confirmOut').disabled = true;
    try { await api('logout', 'POST'); store.forgetHevy(); location.reload(); } catch (e) { $('outState').textContent = e.message; $('confirmOut').disabled = false; }
  };
}
function account() {
  const file = S.source === 'file', example = S.sample && S.mine;
  $('account').innerHTML = `${!S.connected && S.ready ? '<a class="button primary" href="/auth/login">Connect Hevy</a>' : ''}${example ? '<button id="back">Back to my training</button>' : ''}${file ? '<button id="forget" class="link">Remove my data</button>' : ''}${S.connected ? '<button id="logout" class="link">Disconnect</button>' : ''}`;
  $('example').hidden = !S.sample; $('dataSection').hidden = S.connected;
  const connect = $('account').querySelector('[href="/auth/login"]');
  if (connect) connect.onclick = (e) => { e.preventDefault(); askConnect(); };
  if (S.connected) $('logout').onclick = askDisconnect;
  if (example) $('back').onclick = () => { const m = S.mine; S.mine = null; notice(''); if (m.raw) useWorkouts(m.raw, m.source); else boot(); };
  if (file) $('forget').onclick = () => { store.set('export', null); notice('Your workouts were removed from this browser.'); useWorkouts(sampleWorkouts(), 'sample'); };
}
function showExample() { S.mine = { raw: S.sample ? null : S.raw.length ? S.raw : null, source: S.source }; useWorkouts(sampleWorkouts(), 'sample'); scrollTo(0, 0); }

// The export is read in the browser and never uploaded.
async function loadFile(file) {
  try {
    const { workouts, skipped, lb } = workoutsFromCsv(await file.text());
    if (!normalise(workouts).length) throw new Error('This file has no completed sets in it.');
    if (lb) store.set('unit', 'lb');
    store.set('export', workouts);
    S.mine = null; useWorkouts(workouts, 'file');
    notice(`Loaded ${many(workouts.length, 'workout')}.${skipped ? ` ${many(skipped, 'row')} could not be read and were left out.` : ''} They stay in this browser.`);
    scrollTo(0, 0);
  } catch (e) { notice(e.message); }
}

function useWorkouts(raw, source) {
  S.raw = raw; S.ws = normalise(raw); S.source = source; S.sample = source === 'sample'; S.picks = store.get(`picks:${source}`); S.now = new Date(); S.status = status(S.ws, S.now);
  const { mode, breaks = [], since } = S.status;
  if (mode === 'empty') return;
  $('unit').value = store.get('unit') || guessUnit(S.ws);
  const older = breaks.findLastIndex((b) => b.lifts.length && b !== S.status.current);
  S.lastBreak = older >= 0 ? older : breaks.findLastIndex((b) => b.lifts.length);
  $('scenario').innerHTML = [
    mode === 'away' && `<option value="now">The break I'm on now (${many(since, 'day')})</option>`,
    mode === 'returning' && `<option value="returning">My comeback since ${fmtDate(S.status.current.end)}</option>`,
    `<option value="future">A break I'm about to take</option>`,
    ...breaks.map((b, i) => ({ b, i })).reverse().map(({ b, i }) => `<option value="r${i}">Replay: ${b.days} days off, ${fmtDate(b.start, 1)}</option>`),
  ].filter(Boolean).join('');
  // Someone training steadily sees the plan tested on their own last break first.
  if (mode === 'steady' && S.lastBreak >= 0) $('scenario').value = `r${S.lastBreak}`;
  const today = isoLocal(S.now);
  $('returnDate').value = $('leave').value = today; $('returnDate').min = $('leave').min = today;
  document.body.classList.remove('loading'); account(); restore();
}

// Keyed by when the break began, so a plan carries on once the first workout back is logged.
const saveKey = () => { const sc = $('scenario').value, from = sc === 'now' ? S.status.last : sc === 'returning' ? S.status.current.start : null; return `plan:${S.source}:${from ? isoLocal(from) : sc}`; };
function restore() { const v = store.get(saveKey()) || {}; S.feel = v.feel || []; S.out = new Set(v.out || []); S.edits = v.edits || []; $('reason').value = v.reason || 'life';
  S.week = $('scenario').value === 'returning' ? Math.floor(daysBetween(S.status.current.end, S.now) / 7) : 0; keep(compute); }
const save = () => store.set(saveKey(), { feel: S.feel, out: [...S.out], edits: S.edits, reason: $('reason').value });

function compute() {
  const sc = $('scenario').value, { ws, now } = S, breaks = S.status.breaks || [], last = S.status.last;
  const opts = { reason: $('reason').value, unit: $('unit').value, feel: S.feel, out: S.out };
  const began = sc === 'returning' ? S.status.current.start : last;
  S.pickFrom = began;
  opts.chosen = chosenSessions(began);
  S.auto = sc === 'returning' ? liftedByWeek(ws, S.status.current.end, now) : [];
  opts.done = results();
  $('awayBox').hidden = $('leaveBox').hidden = sc !== 'future'; $('returnBox').hidden = sc !== 'now';
  const v = { kind: sc[0] === 'r' && sc !== 'returning' ? 'replay' : sc, past: breaks, start: began };
  if (v.kind === 'replay') {
    v.brk = breaks[+sc.slice(1)]; Object.assign(v, replay(ws, v.brk, opts)); v.past = findBreaks(ws.filter((w) => w.date <= v.brk.start), v.brk.start);
  } else if (sc === 'returning') {
    const b = S.status.current; v.brk = b; v.past = breaks.slice(0, -1);
    v.plan = buildPlan(ws, { ...opts, breakStart: b.start, returnDate: b.end, past: v.past });
  } else {
    const day = (id) => { const [y, m, d] = ($(id).value || isoLocal(now)).split('-').map(Number), x = new Date(y, m - 1, d), t = addDays(now, 0); return x < t || Number.isNaN(+x) ? t : x; };
    const start = sc === 'future' ? day('leave') : last, away = Math.min(365, Math.max(7, Math.round(+$('away').value) || 14));
    v.start = start; v.back = sc === 'future' ? addDays(start, away) : day('returnDate');
    v.plan = buildPlan(ws, { ...opts, breakStart: start, returnDate: v.back, past: breaks });
  }
  v.base = v.plan;
  if (v.kind !== 'replay') v.base = buildPlan(ws, { ...opts, feel: [], done: [], breakStart: v.start, returnDate: v.plan.returnDate, past: v.past });
  S.view = v; S.week = Math.min(S.week, v.plan.weeks.length - 1); render();
}

// Redrawing replaces buttons, so put the keyboard back where it was.
function keep(draw) {
  const a = document.activeElement, sel = a?.id ? `#${CSS.escape(a.id)}` : ['x', 'w', 'feel', 'hurt'].filter((k) => a?.dataset?.[k] != null).map((k) => `[data-${k}="${CSS.escape(a.dataset[k])}"]`)[0];
  draw(); if (sel && !document.activeElement?.closest('dialog')) document.querySelector(sel)?.focus({ preventScroll: true });
}

// How the replayed plan compares with what really happened.
function verdict({ pairs, ratio, brk, plan }) {
  if (!pairs.length) return "You didn't log the same weighted lifts in your first week back, so there is nothing to compare.";
  const bars = pairs.filter((x) => BARBELL.test(x.ex.title)), big = pairs.find((x) => /squat|sentadilla/i.test(x.ex.title) && BARBELL.test(x.ex.title)) || (bars.length ? bars : pairs).reduce((a, b) => (b.ex.normal.kg > a.ex.normal.kg ? b : a)), off = Math.round(Math.abs(ratio - 1) * 100);
  const call = off <= 4 ? 'about right' : ratio > 1 ? `about ${off}% too cautious` : `about ${off}% too heavy`;
  return `For ${big.ex.title}, the plan said ${load(big.ex.kg)} × ${big.ex.reps} and you did ${load(big.did.kg)} × ${big.did.reps}. Over ${many(pairs.length, 'lift')}, week 1 was ${call}. `
    + (brk.backDays != null ? `Most lifts were back in ${many(brk.backDays, 'day')}; the plan allowed ${many(plan.weeks.length, 'week')}.` : `Most lifts weren't back within ${many(brk.followed, 'day')}; the plan allowed ${many(plan.weeks.length, 'week')}.`);
}

function render() {
  const { plan, kind, brk } = S.view, n = plan.weeks.length, p = plan.pace, { mode, breaks, last } = S.status, steady = kind === 'future' && mode === 'steady';
  const similar = p.like.length === 1 ? 'last similar break' : `${p.like.length} similar breaks`;
  const lastEnd = breaks.length ? breaks[breaks.length - 1].end : S.ws[0].date, run = Math.floor(daysBetween(lastEnd, last) / 7);
  $('headline').textContent = kind === 'replay' ? `Your ${plan.days}-day break, replayed` : kind === 'returning' ? `You're ${many(Math.max(1, daysBetween(brk.end, S.now)), 'day')} into your comeback`
    : steady && run >= 4 ? `${run} weeks without a long break.` : kind === 'future' ? `${plan.days} days off. ${many(n, 'week')} back.` : `${plan.days} days away. ${many(n, 'week')} back.`;
  const source = p.kept != null ? `A rule of thumb starts you at ${pct(p.base)}. After your ${similar}, you started at ${pct(p.kept)}. This plan starts at ${pct(p.start)}.`
    : `${breaks.length ? 'None of your past breaks was this long' : 'You have no past break in Hevy to learn from'}, so week 1 uses a cautious rule of thumb: ${pct(p.start)} of your normal.`;
  $('summary').textContent = kind === 'replay' ? verdict(S.view) : steady && run >= 4 ? `If you take ${plan.days} days off, this plan has you back in ${many(n, 'week')}, starting at ${pct(p.start)}.` : source;
  const buttons = [];
  if (kind !== 'replay' && S.lastBreak >= 0) buttons.push(['tryReplay', 'Test it on your last break', () => { $('scenario').value = `r${S.lastBreak}`; restore(); scrollTo(0, 0); }]);
  if (!S.sample && !breaks.length) buttons.push(['tryExample', 'See an example comeback', showExample]);
  if (kind === 'replay') buttons.push(['tryPlan', mode === 'steady' ? 'Plan a break' : 'Back to my plan', () => { $('scenario').selectedIndex = 0; restore(); scrollTo(0, 0); }]);
  heroButtons(buttons);
  $('planTitle').textContent = kind === 'replay' ? 'What the plan would have said' : kind === 'future' ? 'Your way back' : 'Your weeks';
  $('whyNumbers').innerHTML = [[`Rule of thumb for ${plan.days} days off`, pct(p.base)], [p.kept != null ? `Your first sessions after ${p.like.length === 1 ? 'a similar break' : `${p.like.length} similar breaks`}` : 'Your similar breaks', p.kept != null ? pct(p.kept) : 'None yet'], ['This plan, week 1', pct(p.start)]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  $('planWhy').textContent = `${p.kept != null ? 'The plan blends the two and stays on the careful side.' : 'With no similar break to learn from, the plan uses the rule of thumb.'}${p.cut ? ` It then takes off ${Math.round(p.cut * 100)} points because of ${$('reason').value === 'injury' ? 'an injury, and adds two weeks' : 'illness'}.` : ''}${
    p.like.length === 1 && p.backDays != null ? ` After that break, your lifts got back to old strength in ${many(Math.round(p.backDays), 'day')}.` : p.like.length ? ` Your lifts got back to old strength after ${p.recovered} of ${many(p.like.length, 'similar break')}${p.backDays != null ? `, typically in ${many(Math.round(p.backDays), 'day')}` : ', so your history is not used to shorten the plan'}.` : ''}`;
  $('weeks').innerHTML = plan.weeks.map((w, i) => { const part = w.did != null && w.logged < w.total; return `<button aria-pressed="${i === S.week}" data-w="${i}" aria-label="Week ${i + 1}, ${w.did != null ? `did ${pct(w.did)}` : pct(w.share)} of normal"><i class="${w.did != null ? 'did' : ''}" style="height:${(w.did ?? w.share) * 100}%">${pct(w.did ?? w.share)}</i><span>Week ${i + 1}${w.did == null ? '' : part ? `<br>${w.logged} of ${w.total} lifts` : '<br>done'}</span></button>`; }).join('');
  $('weeks').querySelectorAll('button').forEach((b) => { b.onclick = () => { S.week = +b.dataset.w; keep(render); }; });
  renderWeek(); renderHistory();
}
function heroButtons(list) {
  $('heroActions').innerHTML = list.map(([id, text]) => `<button id="${id}">${text}</button>`).join('');
  for (const [id, , act] of list) $(id).onclick = act;
}

function renderWeek() {
  const { plan, actual, kind } = S.view, w = plan.weeks[S.week], open = kind !== 'replay' && plan.returnDate <= S.now;
  $('weekText').innerHTML = `<b>From ${esc(fmtDate(w.date))}: train ${many(w.days, 'day')}</b>, and stop each set with about ${many(w.left, 'rep')} left.${w.days < w.sessions.length ? ' Rotate through the sessions below.' : ''}`;
  $('after').hidden = !open; $('choose').hidden = kind === 'replay';
  $('laterNote').hidden = open || kind === 'replay'; $('laterNote').textContent = `Once you're back on ${fmtDate(plan.returnDate)}, you can log what you lift here and the plan will follow it.`;
  $('log').textContent = w.did != null ? `Edit what I lifted in week ${S.week + 1}` : `Enter what I lifted in week ${S.week + 1}`;
  $('refresh').hidden = S.source !== 'hevy';
  $('feel').querySelector('legend').textContent = `How did week ${S.week + 1} feel?`;
  $('feelButtons').innerHTML = Object.entries(FEEL).map(([k, label]) => `<button type="button" data-feel="${k}" aria-pressed="${S.feel[S.week] === k}">${label}</button>`).join('');
  $('feelButtons').querySelectorAll('button').forEach((b) => { const k = b.dataset.feel; b.onclick = () => { S.feel[S.week] = S.feel[S.week] === k ? null : k; save(); keep(compute); }; });
  const names = [...new Map(w.sessions.flatMap((s) => s.exercises).map((e) => [e.id, e.title])).entries()], pain = S.feel[S.week] === 'pain';
  $('hurt').hidden = !pain;
  $('hurtButtons').innerHTML = !pain ? '' : names.map(([id, t]) => `<button type="button" data-hurt="${esc(id)}" aria-pressed="${S.out.has(id)}">${esc(t)}</button>`).join('');
  const toggle = (id) => { if (S.out.has(id)) S.out.delete(id); else S.out.add(id); save(); keep(compute); };
  $('hurtButtons').querySelectorAll('button').forEach((b) => { b.onclick = () => toggle(b.dataset.hurt); });
  const hurtBefore = S.feel.slice(0, plan.weeks.length).includes('pain') && open;
  $('caution').hidden = kind === 'replay' || !($('reason').value === 'injury' || hurtBefore);
  $('caution').textContent = hurtBefore ? 'You said something hurt. The next week is 10% lighter and the plan climbs from there, but lighter is not a fix. Leave out the exercise that hurt and have it checked before loading it again.'
    : 'Only start this once a professional has cleared you to train. Leave out any exercise that loads the injured area.';
  renderReplan();
  $('sessions').innerHTML = w.sessions.map((s) => `<article><h3>${esc(s.title)}</h3>${s.exercises.map((e) => {
    const did = kind === 'replay' ? S.week === 0 && actual.get(e.id) : w.lifted?.[e.id], off = S.out.has(e.id);
    return `<div class="lift${off ? ' out' : ''}"><b>${esc(e.title)}</b><span class="do">${e.sets} × ${esc(e.kg && e.reps ? `${e.reps} at ${load(e.kg)}` : dose(e))}</span><small>${{ older: 'Last logged', routine: 'In your routine' }[e.normal.from] || 'Normal'}: ${e.normal.sets} × ${esc(e.normal.kg && e.normal.reps ? `${e.normal.reps} at ${load(e.normal.kg)}` : dose(e.normal))}</small>${kind === 'replay' ? '' : `<button data-x="${esc(e.id)}">${off ? 'Put back' : 'Leave out'}</button>`}${did ? `<span class="did">You ${kind === 'replay' ? 'really ' : ''}did: ${esc(dose(did))}</span>` : ''}</div>`;
  }).join('')}</article>`).join('');
  $('sessions').querySelectorAll('[data-x]').forEach((b) => { b.onclick = () => { toggle(b.dataset.x); }; });
  $('send').hidden = kind === 'replay' || S.source !== 'hevy';
  $('sendNote').textContent = kind === 'replay' ? (S.week ? '' : 'What you really did is your best set in the first seven days back.')
    : S.source === 'hevy' ? 'You see every routine before anything is saved.' : S.source === 'file' ? 'To save this week in Hevy as routines, connect your account.' : S.ready ? 'Connect Hevy to get your own plan and save it as routines.' : '';
  drawBar(w);
}

// The picture: this week's plates, solid, inside the outline of your normal load.
function drawBar(w) {
  const all = w.sessions.flatMap((s) => s.exercises).filter((e) => BARBELL.test(e.title) && e.normal.kg > 20 && !S.out.has(e.id));
  $('barFigure').hidden = !all.length; if (!all.length) return;
  const lift = all.find((e) => /squat|sentadilla/i.test(e.title)) || all.reduce((a, b) => (b.normal.kg > a.normal.kg ? b : a));
  const lb = $('unit').value === 'lb', k = lb ? 1 / 0.45359237 : 1, rod = lb ? 45 : 20;
  const kinds = lb ? [[45, 190, 24, '#e6334b'], [35, 164, 20, '#ffcb2e'], [25, 138, 18, '#2fae66'], [10, 98, 15, '#fff'], [5, 78, 12, '#aebcf0'], [2.5, 62, 10, '#fff']]
    : [[25, 190, 26, '#e6334b'], [20, 190, 22, '#5f86ff'], [15, 164, 20, '#ffcb2e'], [10, 138, 18, '#2fae66'], [5, 98, 15, '#fff'], [2.5, 78, 12, '#e6334b'], [1.25, 62, 10, '#aebcf0']];
  const plates = (kg) => { let side = (kg * k - rod) / 2 + 0.01; const out = []; for (const t of kinds) while (side >= t[0] && out.length < 9) { out.push(t); side -= t[0]; } return out; };
  const now = plates(lift.kg), norm = plates(lift.normal.kg), mid = 105;
  const side = (dir) => {
    const at = (list, f) => { let x = 0; return list.map((t) => { const s = f(t, dir > 0 ? 640 + x : 360 - x - t[2]); x += t[2] + 3; return s; }).join(''); };
    return at(norm, (t, x) => `<rect x="${x}" y="${mid - t[1] / 2}" width="${t[2]}" height="${t[1]}" rx="4" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.5" stroke-dasharray="4 4"/>`)
      + at(now, (t, x) => `<rect x="${x}" y="${mid - t[1] / 2}" width="${t[2]}" height="${t[1]}" rx="4" fill="${t[3]}"/><rect x="${x + t[2] - 5}" y="${mid - t[1] / 2 + 5}" width="3" height="${t[1] - 10}" rx="1.5" fill="#000" opacity=".16"/>`);
  };
  $('bar').innerHTML = `<svg viewBox="130 0 740 210" role="img" aria-label="Barbell loaded for this week, with your normal plates outlined"><rect x="150" y="${mid - 8}" width="700" height="16" rx="4" fill="#c9d2f2"/><rect x="368" y="${mid - 5}" width="264" height="10" fill="#8f9fd6"/><rect x="361" y="${mid - 17}" width="9" height="34" rx="2" fill="#c9d2f2"/><rect x="630" y="${mid - 17}" width="9" height="34" rx="2" fill="#c9d2f2"/>${side(-1)}${side(1)}</svg>`;
  $('barCaption').textContent = lift.kg < lift.normal.kg ? `${lift.title}, week ${w.index + 1}: ${load(lift.kg)}. The outlines are ${S.sample ? 'the' : 'your'} normal ${load(lift.normal.kg)}.` : `${lift.title}, week ${w.index + 1}: back to your normal ${load(lift.normal.kg)}.`;
}

const showTip = (ev, text) => { const t = $('tip'); t.textContent = text; t.hidden = false; t.style.left = `${Math.min(innerWidth - 230, ev.clientX + 12)}px`; t.style.top = `${ev.clientY + 14}px`; };
const tips = (svg) => svg.querySelectorAll('[data-t]').forEach((e) => { e.onpointermove = (ev) => showTip(ev, e.dataset.t); e.onpointerleave = () => { $('tip').hidden = true; }; });

function renderHistory() {
  const bs = S.status.breaks || [], good = bs.filter((b) => b.lifts.length);
  const away = S.status.mode === 'away', whose = S.sample ? 'This lifter has' : 'You have';
  $('historyTitle').textContent = bs.length ? `${whose} come back from ${many(bs.length, 'break')} before` : away ? 'This is your first long break in Hevy' : 'No long breaks yet';
  const back = good.filter((b) => b.backDays != null);
  $('historyText').textContent = (!bs.length ? (away ? 'There is no earlier comeback to learn from, so this plan leans on the rule of thumb. It will learn from this one.' : 'There is no long gap in the workouts we can see.')
    : !good.length ? 'There is too little data around them to compare lifts.' : `Lifts got back to old strength after ${back.length} of ${good.length}${back.length ? `: ${back.map((b) => `${many(b.backDays, 'day')} after ${b.days} off`).join(', ')}` : ''}.`) + (S.capped ? ' Only the latest 600 workouts were read.' : '');
  const svg = $('timeline'), W = svg.clientWidth || 500, H = 250, first = S.ws[0].date;
  const from = new Date(Math.max(first, addDays(S.now, -730))), weeks = Math.max(4, Math.ceil((daysBetween(from, S.now) + 1) / 7));
  const count = Array(weeks).fill(0);
  for (const w of S.ws) if (w.date >= from) count[Math.min(weeks - 1, Math.floor(daysBetween(from, w.date) / 7))]++;
  const max = Math.max(3, ...count), x = (d) => daysBetween(from, d) / 7 * W / weeks, base = H - 28, y = (c) => base - c / max * (base - 34);
  const spans = [...bs, ...(S.status.mode === 'away' ? [{ start: S.status.last, end: S.now, days: S.status.since }] : [])].filter((b) => b.end > from);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('aria-label', 'Workouts per week over time, with breaks shaded');
  svg.innerHTML = spans.map((b) => { const a = Math.max(0, x(b.start)), z = x(b.end); return `<rect x="${a}" y="22" width="${Math.max(3, z - a)}" height="${base - 22}" fill="var(--yellow)" opacity=".5"/><text class="on" x="${Math.min(W - 24, Math.max(24, (a + z) / 2))}" y="15" text-anchor="middle">${b.days} days</text>`; }).join('')
    + count.map((c, i) => `${c ? `<rect x="${i * W / weeks + 0.5}" y="${y(c)}" width="${Math.max(1.5, W / weeks - 2)}" height="${base - y(c)}" rx="1.5" fill="var(--blue)"/>` : ''}<rect x="${i * W / weeks}" y="22" width="${W / weeks}" height="${base - 22}" fill="transparent" data-t="Week of ${fmtDate(addDays(from, i * 7), 1)}: ${many(c, 'workout')}"/>`).join('')
    + `<line x1="0" x2="${W}" y1="${base}" y2="${base}" stroke="var(--soft)"/><text x="0" y="${H - 8}">${fmtDate(from, 1)}</text><text x="${W}" y="${H - 8}" text-anchor="end">Today</text>`;
  tips(svg); drawCurves(good.filter((b) => b.curve.length > 1).slice(-4));
  $('breaks').innerHTML = bs.length ? `<thead><tr><th>Break</th><th>Days off</th><th>First session back</th><th>Back to old strength</th></tr></thead><tbody>${[...bs].reverse().map((b) => `<tr><td>${fmtDate(b.start, 1)}</td><td>${b.days}</td><td>${b.retained == null ? 'Too little data' : pct(b.retained)}</td><td>${b.retained == null ? 'Too little data' : b.backDays == null ? `Not within ${many(b.followed, 'day')}` : many(b.backDays, 'day')}</td></tr>`).join('')}</tbody>` : '';
}

function drawCurves(list) {
  const svg = $('curves'); svg.closest('figure').hidden = !list.length; if (!list.length) return;
  const W = svg.clientWidth || 500, H = 250, L = 44, R = 92, base = H - 28;
  const vals = list.flatMap((b) => b.curve.map((c) => c.share)), lo = Math.min(0.8, Math.floor(Math.min(...vals) * 10) / 10), hi = Math.max(1.05, Math.ceil(Math.max(...vals) * 20) / 20);
  const wk = Math.min(12, Math.max(...list.flatMap((b) => b.curve.map((c) => c.week)))), x = (w) => L + (w - 1) / Math.max(1, wk - 1) * (W - L - R), y = (s) => base - (s - lo) / (hi - lo) * (base - 16);
  const target = S.view.plan.days;
  const main = [...list].sort((a, b) => Math.abs(a.days - target) - Math.abs(b.days - target))[0];
  const ticks = []; for (let t = lo; t <= hi + 0.001; t += 0.1) ticks.push(t);
  const ends = list.map((b) => { const c = b.curve.filter((p) => p.week <= wk); return { b, c, y: y(c[c.length - 1].share) }; }).sort((a, b) => a.y - b.y);
  ends.forEach((e, i) => { e.ty = i ? Math.max(e.y, ends[i - 1].ty + 17) : e.y; });
  const over = Math.max(0, ends[ends.length - 1].ty - base); ends.forEach((e) => { e.ty -= over; });
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('aria-label', 'Median strength by week after each past break, as a share of strength before it');
  svg.innerHTML = ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="${Math.abs(t - 1) < 0.01 ? 'var(--ink)' : 'var(--line)'}"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${pct(t)}</text>`).join('')
    + ends.sort((a) => (a.b === main ? 1 : -1)).map(({ b, c, ty }) => { const on = b === main, col = on ? 'var(--blue)' : 'var(--soft)';
      return `<polyline points="${c.map((p) => `${x(p.week)},${y(p.share)}`).join(' ')}" fill="none" stroke="${col}" stroke-width="${on ? 3 : 2}" stroke-linejoin="round"/>${c.map((p) => `<circle cx="${x(p.week)}" cy="${y(p.share)}" r="4" fill="${col}"/><circle cx="${x(p.week)}" cy="${y(p.share)}" r="13" fill="transparent" data-t="Week ${p.week} after ${b.days} days off: ${pct(p.share)} (${many(p.n, 'lift')})"/>`).join('')}<text class="${on ? 'on' : ''}" x="${x(c[c.length - 1].week) + 9}" y="${ty + 4}">${b.days} days off</text>`; }).join('')
    + `<text x="${L}" y="${H - 8}">Week 1 back</text><text x="${W - R}" y="${H - 8}" text-anchor="end">Week ${wk}</text>`;
  tips(svg);
}

function openDialog(html) { $('dialogBody').innerHTML = html; if (!$('dialog').open) $('dialog').showModal(); $('dialogBody').focus({ preventScroll: true }); $('dialog').scrollTop = 0; const c = $('dialogBody').querySelector('[data-close]'); if (c) c.onclick = () => $('dialog').close(); }

function sendWeek() {
  const w = S.view.plan.weeks[S.week], ids = store.get('routines') || {};
  const known = (r) => { const t = r.title.replace(/^Comeback week \d+: /, ''), id = S.ours.get(t) || ids[t]; return id && (!S.hevyIds || S.hevyIds.has(id)) ? id : null; };
  const list = w.sessions.map((s, i) => ({ i, r: toRoutine(s, w, S.out) })).filter((x) => x.r.exercises.length);
  const left = [...S.ours.keys()].filter((t) => !list.some((x) => x.r.title.endsWith(`: ${t}`)));
  const names = new Map(w.sessions.flatMap((s) => s.exercises).map((e) => [e.id, e.title]));
  openDialog(`<h2>Save to Hevy?</h2><p>${list.some((x) => known(x.r)) ? 'This replaces the comeback routines this app saved earlier, and adds any that are missing.' : `This adds ${many(list.length, 'new routine')} to your Hevy account.`} Your other routines are not touched.</p>${left.length ? `<p>From an earlier plan, Hevy also has: ${esc(left.join(', '))}. This app can't delete routines, so remove them in Hevy if you don't need them.</p>` : ''}${list.map(({ r }) => `<h3>${esc(r.title)}</h3><ul>${r.exercises.map((e) => { const s = e.sets[0]; return `<li>${esc(names.get(e.exercise_template_id))}: ${e.sets.length} × ${esc(dose({ kg: s.weight_kg, reps: s.reps, seconds: s.duration_seconds, meters: s.distance_meters }))}</li>`; }).join('')}</ul>`).join('')}<div class="stick"><p id="saveState" role="status"></p><div class="actions tight"><button id="confirmSend" class="primary">Save to Hevy</button><button data-close>Cancel</button></div></div>`);
  let from = 0;
  $('confirmSend').onclick = async () => {
    $('confirmSend').disabled = S.saving = true; const close = $('dialogBody').querySelector('[data-close]'); close.disabled = true;
    try {
      for (; from < list.length; from++) {
        const { r } = list[from], t = r.title.replace(/^Comeback week \d+: /, ''), old = known(r); $('saveState').textContent = `Saving ${from + 1} of ${list.length}`;
        let res;
        if (old) try { res = await api(`routines/${old}`, 'PUT', r); } catch (e) { if (e.status !== 404) throw e; }
        res = res || await api('routines', 'POST', r);
        const id = res.id || old; if (id) { ids[t] = id; S.ours.set(t, id); S.hevyIds?.add(id); store.set('routines', ids); }
      }
      $('saveState').textContent = 'Saved. Open Hevy and look under Routines.'; $('confirmSend').hidden = true; $('dialogBody').querySelector('[data-close]').textContent = 'Close';
    } catch (e) { $('saveState').textContent = `${from ? `${from} of ${list.length} saved. ` : ''}${e.message}`; $('confirmSend').disabled = false; $('confirmSend').textContent = 'Try again'; }
    S.saving = close.disabled = false;
  };
}

// Results per week: what Hevy has logged since the return, with your own edits on top.
function results() {
  return Array.from({ length: Math.max(S.auto.length, S.edits.length) }, (_, i) => {
    const mine = S.edits[i];
    if (!mine && !(i in S.auto)) return undefined;
    if (!mine && S.auto[i] === null) return null;
    return Object.fromEntries(Object.entries({ ...S.auto[i], ...mine }).filter(([, v]) => v));
  });
}

function renderReplan() {
  const { plan, base, kind } = S.view, done = plan.weeks.filter((w) => w.did != null), last = done[done.length - 1], next = last && plan.weeks[last.index + 1];
  $('replan').hidden = kind === 'replay' || !last; if (!last || kind === 'replay') return;
  const n = plan.weeks.length, b = base.weeks.length, waiting = last.total - last.logged;
  $('replan').textContent = `Week ${last.index + 1}: asked ${pct(last.askedOfLogged)}, did ${pct(last.did)}${waiting ? ` on ${last.logged} of ${last.total} exercises. The other ${waiting === 1 ? 'one waits' : `${waiting} wait`} at the same weight until you log ${waiting === 1 ? 'it' : 'them'}` : ''}. ${next ? `Week ${next.index + 1} asks for ${pct(next.share)} overall.` : "You're back to your normal."}${n === b ? ` The plan still takes ${many(n, 'week')}.` : ` The plan now takes ${many(n, 'week')} instead of ${b}.`}`;
}

function logWeek() {
  const i = S.week, w = S.view.plan.weeks[i], lb = $('unit').value === 'lb', k = lb ? 0.45359237 : 1, auto = S.auto[i] || {};
  const lifts = [...new Map(w.sessions.flatMap((s) => s.exercises).filter((e) => !S.out.has(e.id)).map((e) => [e.id, e])).values()];
  const recent = [...S.ws].reverse().slice(0, 10), show = (v) => (v == null ? '' : String(Math.round(v * 100) / 100));
  const now = w.lifted || {};
  const field = (n, f, label, asked, v) => `<label>${label}<input data-n="${n}" data-f="${f}" id="log-${n}-${f}" inputmode="decimal" autocomplete="off" placeholder="${show(asked)}" value="${show(v)}"></label>`;
  openDialog(`<h2>What did you lift in week ${i + 1}?</h2><p>Enter your best set of each exercise. Leave blank anything you skipped. The rest of the plan changes to match.</p>
    <label>Fill in from a logged workout<select id="logFrom"><option value="">Choose a workout</option>${recent.map((r, n) => `<option value="${n}">${esc(r.title)}, ${fmtDate(r.date, 1)}</option>`).join('')}</select></label>
    <div class="actions tight"><button id="logAsked">Fill in as planned</button></div>
    ${lifts.map((e, n) => { const v = now[e.id] || {}; return `<div class="logrow"><b>${esc(e.title)}</b><small>Asked: ${esc(dose(e))}</small><div>${e.kg ? field(n, 'kg', `Weight (${lb ? 'lb' : 'kg'})`, e.kg / k, v.kg && v.kg / k) : ''}${e.reps ? field(n, 'reps', 'Reps', e.reps, v.reps) : ''}${!e.reps && e.seconds ? field(n, 'seconds', 'Seconds', e.seconds, v.seconds) : ''}</div></div>`; }).join('')}
    <div class="stick"><p id="logState" role="status"></p><div class="actions tight"><button id="logSave" class="primary">Save and replan</button>${S.edits[i] ? '<button id="logClear">Undo my edits</button>' : ''}<button data-close>Cancel</button></div></div>`);
  const inputs = [...$('dialogBody').querySelectorAll('.logrow input')], of = (n) => inputs.filter((x) => +x.dataset.n === n);
  const fill = (n, set) => of(n).forEach((x) => { const f = x.dataset.f, v = set[f]; x.value = show(f === 'kg' && v ? v / k : v); });
  $('logFrom').onchange = () => {
    const r = recent[$('logFrom').value]; if (!r) return;
    let hit = 0; lifts.forEach((e, n) => { const sets = r.exercises.filter((x) => x.id === e.id).flatMap((x) => x.sets); if (sets.length) { fill(n, topSet(sets)); hit++; } });
    $('logState').textContent = hit ? `Filled in ${many(hit, 'exercise')}. You can change any number, or add another workout.` : "That workout has none of this plan's exercises.";
  };
  $('logAsked').onclick = () => { lifts.forEach((e, n) => { if (of(n).every((x) => !x.value)) fill(n, e); }); $('logState').textContent = 'Filled in the blanks with what was asked.'; };
  const sure = new Set();
  const finish = () => { save(); $('dialog').close(); keep(compute); $('replan').scrollIntoView({ block: 'center' }); };
  $('logSave').onclick = () => {
    const mine = {};
    for (const [n, e] of lifts.entries()) {
      const v = {}; let any = false, bad = null;
      for (const x of of(n)) {
        const raw = x.value.trim().replace(',', '.'), num = Number(raw); if (raw) any = true;
        if (!raw || !(num > 0) || num > 5000) bad = bad || x; else v[x.dataset.f] = x.dataset.f === 'kg' ? num * k : Math.round(num);
      }
      if (any && bad) { $('logState').textContent = `Check ${e.title}: fill in every box, or leave them all blank.`; bad.focus(); return; }
      const x = any && worth(v, e); if (x > 1.2 && !sure.has(e.id)) { sure.add(e.id); $('logState').textContent = `${e.title}: ${dose(v)} is far above your normal ${dose(e.normal)}. Fix it, or save again to keep it.`; of(n)[0].focus(); return; }
      const had = auto[e.id];
      if (!any) { if (had) mine[e.id] = null; }
      else if (!had || ['kg', 'reps', 'seconds'].some((f) => f in v && Math.abs(v[f] - (had[f] || 0)) > 0.01)) mine[e.id] = v;
    }
    S.edits[i] = Object.keys(mine).length ? mine : null; finish();
  };
  if ($('logClear')) $('logClear').onclick = () => { S.edits[i] = null; finish(); };
}

// The newest page is enough: it holds the last ten workouts.
async function refresh() {
  const b = $('refresh'); b.disabled = true; b.textContent = 'Checking Hevy';
  try {
    const { workouts } = await api('workouts?page=1'), have = new Set(S.raw.map((w) => w.id)), fresh = workouts.filter((w) => !have.has(w.id));
    const before = $('scenario').value; useWorkouts([...new Map([...S.raw, ...workouts].map((w) => [w.id, w])).values()], 'hevy');
    if (!(before === 'now' && S.status.mode === 'returning') && [...$('scenario').options].some((o) => o.value === before)) { $('scenario').value = before; restore(); }
    notice(fresh.length ? `Found ${many(fresh.length, 'new workout')}.${S.status.mode === 'returning' ? ' Your comeback has been updated from what you lifted.' : ''}` : 'No new workouts in Hevy yet.');
  } catch (e) { notice(e.message); }
  b.disabled = false; b.textContent = 'Check Hevy for new workouts'; $('notice').scrollIntoView({ block: 'center' });
}

async function shareCard() {
  const c = document.createElement('canvas'), g = c.getContext('2d'), { plan, kind, brk } = S.view; c.width = 1080; c.height = 1080;
  await document.fonts?.load('700 100px "Barlow Condensed"').catch(() => {});
  g.fillStyle = '#1b45c4'; g.fillRect(0, 0, 1080, 1080);
  const text = (t, x, y, size, col = '#fff') => { g.fillStyle = col; let s = size; do { g.font = `700 ${s}px "Barlow Condensed","Arial Narrow",sans-serif`; s -= 4; } while (g.measureText(t).width > 940 && s > 20); g.fillText(t, x, y); };
  const past = kind === 'replay' && brk.backDays != null, host = (preview ? SITE : location.origin).replace(/^https?:\/\//, ''), logged = plan.weeks.some((w) => w.did != null);
  text(`${plan.days} days off.`, 70, 200, 170); text(past ? `Back in ${many(brk.backDays, 'day')}.` : `${many(plan.weeks.length, 'week')} back.`, 70, 365, 170, '#ffcb2e');
  const n = plan.weeks.length, bw = 940 / n;
  plan.weeks.forEach((w, i) => { const x = w.did ?? w.share, h = x * 400; g.fillStyle = w.did != null || (!logged && i === n - 1) ? '#ffcb2e' : '#fff'; g.fillRect(70 + i * bw, 850 - h, bw - 10, h); if (n <= 10) { g.fillStyle = '#111a3a'; g.font = `700 ${Math.min(44, bw * 0.36)}px "Barlow Condensed",sans-serif`; g.textAlign = 'center'; g.fillText(pct(x), 70 + i * bw + (bw - 10) / 2, 850 - h + 50); g.textAlign = 'left'; } });
  text(past ? 'The comeback plan I could have had' : logged ? 'My comeback so far, as a share of my normal weights' : 'My comeback plan, as a share of my normal weights', 70, 915, 40);
  text('Comeback Planner', 70, 985, 52, '#ffcb2e'); text(host, 70, 1032, 36);
  const url = c.toDataURL('image/png'), file = new File([await new Promise((ok) => { c.toBlob(ok); })], 'comeback.png', { type: 'image/png' });
  const canShare = !preview && navigator.canShare?.({ files: [file] });
  openDialog(`<h2>Your share card</h2><img alt="Comeback share card" src="${url}"><p>It shows your days off and weekly percentages, not your weights.</p><div class="actions">${canShare ? '<button id="shareNow" class="primary">Share</button>' : ''}${preview ? '' : `<a class="button${canShare ? '' : ' primary'}" download="comeback.png" href="${url}">Download</a>`}<button data-close>Close</button></div>`);
  if (canShare) $('shareNow').onclick = () => navigator.share({ files: [file], text: `${plan.days} days off. This is my way back: ${SITE}` }).catch(() => {});
}

for (const id of ['away', 'leave', 'returnDate', 'reason', 'unit']) $(id).addEventListener('input', () => { if (id === 'unit') store.set('unit', $('unit').value); if (id === 'reason' && S.view) save(); if (S.view) keep(compute); });
$('scenario').addEventListener('change', restore);
$('away').addEventListener('change', () => { $('away').value = Math.min(365, Math.max(7, Math.round(+$('away').value) || 14)); });
$('dialog').addEventListener('cancel', (e) => { if (S.saving) e.preventDefault(); });
$('setup').addEventListener('submit', (e) => e.preventDefault());
$('file').onchange = () => { const f = $('file').files[0]; $('file').value = ''; if (f) loadFile(f); };
$('choose').onclick = pickRoutines; $('log').onclick = logWeek; $('refresh').onclick = refresh; $('send').onclick = sendWeek; $('share').onclick = shareCard;
let sized = innerWidth; addEventListener('resize', () => { if (S.view && innerWidth !== sized) { sized = innerWidth; renderHistory(); } });

const ERRORS = { setup: 'Hevy sign-in is not set up on this site yet.', state: 'That sign-in took too long or was opened in another tab. Please try again.', declined: 'Hevy was not connected. You can keep looking at the sample.', exchange: 'Hevy did not complete the sign-in. Please try again.' };
async function boot() {
  document.body.classList.add('loading'); heroButtons([]);
  const err = new URLSearchParams(location.search).get('error');
  if (err) { notice(ERRORS[err] || 'Sign-in did not work. Please try again.'); history.replaceState(null, '', location.pathname); }
  S.connected = false;
  if (!preview) try { const s = await get('session'); S.ready = s.ready; S.connected = s.connected; } catch {}
  if (S.connected) {
    $('headline').textContent = 'Getting your training from Hevy'; $('summary').textContent = ''; $('progress').hidden = false;
    try {
      const raw = await fetchWorkouts(); $('summary').textContent = 'Reading your routines'; await fetchRoutines();
      $('progress').hidden = true;
      if (normalise(raw).length) { useWorkouts(raw, 'hevy'); return; }
      notice('Hevy is connected, but there are no logged workouts yet. Here is an example to look around in.'); useWorkouts(sampleWorkouts(), 'sample'); return;
    } catch (e) {
      $('progress').hidden = true;
      if (e.status !== 401) {
        $('headline').textContent = "Your workouts didn't all load"; $('summary').textContent = `${e.message}${S.pages.size > 1 ? ' Trying again carries on from where it stopped.' : ''}`;
        heroButtons([['again', 'Try again', boot], ['tryExample', 'See an example instead', showExample]]); return;
      }
      S.connected = false; notice(e.message);
    }
  }
  const kept = store.get('export');
  if (kept?.length) useWorkouts(kept, 'file'); else useWorkouts(sampleWorkouts(), 'sample');
}
boot();

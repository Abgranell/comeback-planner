// Thin server for Comeback Planner. Keeps the OAuth secret out of the browser and stores no user data:
// tokens live only in an encrypted, HttpOnly cookie on the person's own device.

const AUTHORIZE = 'https://hevy.com/oauth/authorize';
const TOKEN = 'https://hevy.com/api/token';
const API = 'https://api.hevyapp.com/v1';
const enc = new TextEncoder(), dec = new TextDecoder();

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const fail = (status, error) => json({ error }, status);

async function key(env) {
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode(env.SESSION_SECRET || `session:${env.HEVY_CLIENT_SECRET}`)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(env), enc.encode(JSON.stringify(data)));
  return `${b64(iv)}.${b64(new Uint8Array(box))}`;
}
export async function unseal(env, text) {
  try {
    const [iv, box] = text.split('.').map(unb64);
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await key(env), box)));
  } catch { return null; }
}

const cookieIn = (req, name) => req.headers.get('Cookie')?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const cookieOut = (url, name, value, age) =>
  `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}`;

// Returns tokens, or { rejected } saying whether Hevy refused them (as opposed to being briefly unavailable).
async function exchange(env, params) {
  const res = await fetch(TOKEN, { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: env.HEVY_CLIENT_ID, client_secret: env.HEVY_CLIENT_SECRET, ...params }) }).catch(() => null);
  if (!res?.ok) return { rejected: res?.status === 400 || res?.status === 401 };
  const t = await res.json().catch(() => null);
  if (!t?.access_token || !t.refresh_token || !(t.expires_in > 0)) return { rejected: false };
  return { a: t.access_token, r: t.refresh_token, x: Date.now() + t.expires_in * 1000 };
}
async function sessionCookie(env, url, tokens) {
  const value = await seal(env, tokens);
  if (value.length > 3900) throw new Error('session too large for a cookie');
  return cookieOut(url, 'session', value, 60 * 60 * 24 * 30);
}

// Only the fields the planner uses leave this server: no notes, descriptions or photos.
export const slim = (w) => ({ id: w.id, title: w.title, start_time: w.start_time, routine_id: w.routine_id ?? null,
  exercises: (w.exercises || []).map((e) => ({ title: e.title, exercise_template_id: e.exercise_template_id,
    superset_id: e.superset_id ?? e.supersets_id ?? null,
    sets: (e.sets || []).map(({ type, weight_kg, reps, rep_range, distance_meters, duration_seconds, custom_metric }) =>
      ({ type, weight_kg, reps, rep_range, distance_meters, duration_seconds, custom_metric })) })) });

const num = (v, max) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max);
export function cleanRoutine(r) {
  if (!r || typeof r.title !== 'string' || !r.title.trim() || !Array.isArray(r.exercises) || !r.exercises.length || r.exercises.length > 40) return null;
  const exercises = [];
  for (const e of r.exercises) {
    if (typeof e?.exercise_template_id !== 'string' || !Array.isArray(e.sets) || !e.sets.length || e.sets.length > 20) return null;
    const sets = [];
    for (const s of e.sets) {
      const set = { type: 'normal', weight_kg: s.weight_kg ?? null, reps: s.reps ?? null, distance_meters: s.distance_meters ?? null,
        duration_seconds: s.duration_seconds ?? null, custom_metric: s.custom_metric ?? null };
      if (!num(set.weight_kg, 1000) || !num(set.reps, 1000) || !num(set.distance_meters, 1e6) || !num(set.duration_seconds, 1e5) || !num(set.custom_metric, 1e5)) return null;
      sets.push(set);
    }
    exercises.push({ exercise_template_id: e.exercise_template_id, superset_id: Number.isInteger(e.superset_id) ? e.superset_id : null, notes: null, sets });
  }
  return { title: r.title.slice(0, 100), notes: String(r.notes || '').slice(0, 500), exercises };
}

const BUSY = 'Could not reach Hevy. Try again in a moment.';
const MESSAGES = {
  401: 'Your Hevy connection has expired. Please connect again.',
  403: 'Hevy refused this. The connection may lack permission, or a free account may already have its maximum number of routines.',
  404: 'Hevy could not find that routine.',
  429: 'Hevy is asking us to slow down. Wait a few minutes and try again.',
};

async function handle(req, env) {
  const url = new URL(req.url), { pathname } = url, ready = !!(env.HEVY_CLIENT_ID && env.HEVY_CLIENT_SECRET);
  const redirect_uri = `${url.origin}/auth/callback`;

  if (pathname === '/auth/login') {
    if (!ready) return Response.redirect(`${url.origin}/?error=setup`, 302);
    const state = b64(crypto.getRandomValues(new Uint8Array(24)));
    const to = `${AUTHORIZE}?${new URLSearchParams({ client_id: env.HEVY_CLIENT_ID, redirect_uri, state })}`;
    return new Response(null, { status: 302, headers: { Location: to, 'Set-Cookie': cookieOut(url, 'state', state, 600), 'Cache-Control': 'no-store' } });
  }
  if (pathname === '/auth/callback') {
    const expected = cookieIn(req, 'state'), code = url.searchParams.get('code');
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    headers.append('Set-Cookie', cookieOut(url, 'state', '', 0));
    const go = (where) => { headers.set('Location', `${url.origin}/${where}`); return new Response(null, { status: 302, headers }); };
    if (!ready) return go('?error=setup');
    if (!expected || expected !== url.searchParams.get('state')) return go('?error=state');
    if (!code) return go('?error=declined');
    const tokens = await exchange(env, { grant_type: 'authorization_code', code, redirect_uri });
    if (!tokens.a) return go('?error=exchange');
    headers.append('Set-Cookie', await sessionCookie(env, url, tokens));
    return go('');
  }
  if (!pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(req) : fail(404, 'Not found.');

  // Writes must come from our own page.
  if (req.method !== 'GET' && (req.headers.get('Origin') !== url.origin || req.headers.get('X-Comeback') !== '1')) return fail(403, 'Request blocked.');
  if (pathname === '/api/logout' && req.method === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': cookieOut(url, 'session', '', 0) });

  let tokens = ready ? await unseal(env, cookieIn(req, 'session') || '') : null;
  if (pathname === '/api/session') return json({ ready, connected: !!tokens });
  if (!tokens) return fail(401, MESSAGES[401]);

  let target, init = { method: 'GET' };
  const page = Number(url.searchParams.get('page') || 1);
  const list = pathname === '/api/workouts' ? 'workouts' : 'routines';
  if (req.method === 'GET' && pathname === `/api/${list}`) {
    if (!Number.isInteger(page) || page < 1 || page > 1000) return fail(400, 'Bad page.');
    target = `${API}/${list}?page=${page}&pageSize=10`;
  } else {
    const id = pathname.match(/^\/api\/routines(?:\/([\w-]{1,64}))?$/);
    if (!id || req.method !== (id[1] ? 'PUT' : 'POST')) return fail(404, 'Not found.');
    const routine = cleanRoutine(await req.json().catch(() => null));
    if (!routine) return fail(400, 'That routine is not valid.');
    target = `${API}/routines${id[1] ? `/${id[1]}` : ''}`;
    init = { method: req.method, body: JSON.stringify({ routine: id[1] ? routine : { ...routine, folder_id: null } }) };
  }

  // Page 1 renews early, so the parallel page requests that follow never race to rotate the refresh token.
  const headers = {};
  if (tokens.x - Date.now() < (page === 1 ? 10 : 1) * 60000) {
    tokens = await exchange(env, { grant_type: 'refresh_token', refresh_token: tokens.r });
    if (!tokens.a && !tokens.rejected) return json({ error: BUSY }, 503); // keep the session: this may pass
    if (!tokens.a) return json({ error: MESSAGES[401] }, 401, { 'Set-Cookie': cookieOut(url, 'session', '', 0) });
    headers['Set-Cookie'] = await sessionCookie(env, url, tokens);
  }
  const res = await fetch(target, { ...init, redirect: 'manual', headers: { Authorization: `Bearer ${tokens.a}`, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } }).catch(() => null);
  if (!res) return json({ error: BUSY }, 502, headers); // headers may carry a renewed session
  if (res.headers.get('Retry-After')) headers['Retry-After'] = res.headers.get('Retry-After');
  if (!res.ok) return json({ error: MESSAGES[res.status] || `Hevy returned an error (${res.status}). ${init.body ? 'Check your routines in Hevy before trying again.' : 'Try again later.'}` }, res.status >= 400 ? res.status : 502, headers);
  const data = await res.json().catch(() => null);
  if (init.body) { const r = Array.isArray(data?.routine) ? data.routine[0] : data?.routine; return json({ id: r?.id || null }, 200, headers); }
  if (!Array.isArray(data?.[list])) return json({ error: 'Hevy sent something unexpected. Try again later.' }, 502, headers);
  return json({ page_count: data.page_count || 1, [list]: data[list].map(slim) }, 200, headers);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) { console.error(e?.message); return fail(502, BUSY); }
  },
};

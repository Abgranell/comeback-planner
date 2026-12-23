import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { seal, unseal, slim, cleanRoutine } from '../worker/index.js';
const env = { HEVY_CLIENT_ID: 'id', HEVY_CLIENT_SECRET: 'top-secret', SESSION_SECRET: 's' }, O = 'https://x.test';
const call = (path, init) => worker.fetch(new Request(O + path, init), env);
const mock = (t, fn) => { const calls = []; t.mock.method(globalThis, 'fetch', async (u, i) => { calls.push({ u: String(u), i }); return fn(String(u), i); }); return calls; };
const cookie = async (x = Date.now() + 3.6e6) => `session=${await seal(env, { a: 'acc', r: 'ref', x })}`;
const routine = { title: 'T', exercises: [{ exercise_template_id: 'a', sets: [{ weight_kg: 50, reps: 5 }] }] };
const write = async (extra = {}) => ({ method: 'POST', body: JSON.stringify(routine), headers: { Cookie: await cookie(), Origin: O, 'X-Comeback': '1', ...extra } });

test('login sends state but never the secret', async () => {
  const r = await call('/auth/login'), to = new URL(r.headers.get('Location'));
  assert.equal(to.origin, 'https://hevy.com'); assert.equal(to.searchParams.get('redirect_uri'), `${O}/auth/callback`);
  assert.match(r.headers.get('Set-Cookie'), /HttpOnly; SameSite=Lax; Secure/); assert.ok(r.headers.get('Set-Cookie').includes(to.searchParams.get('state'))); assert.ok(!to.href.includes('top-secret'));
});
test('callback rejects a wrong state without calling Hevy', async (t) => {
  const calls = mock(t, () => Response.json({}));
  const r = await call('/auth/callback?code=c&state=bad', { headers: { Cookie: 'state=good' } });
  assert.match(r.headers.get('Location'), /error=state/); assert.equal(calls.length, 0);
});
test('callback stores tokens encrypted', async (t) => {
  mock(t, () => Response.json({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 }));
  const r = await call('/auth/callback?code=c&state=good', { headers: { Cookie: 'state=good' } });
  const c = r.headers.getSetCookie().find((x) => x.startsWith('session=')), v = c.split(';')[0].slice(8);
  assert.ok(!c.includes('acc')); assert.equal((await unseal(env, v)).r, 'ref'); assert.equal(await unseal({ ...env, SESSION_SECRET: 'z' }, v), null);
});
test('workouts need a session, use Bearer, and drop private fields', async (t) => {
  assert.equal((await call('/api/workouts')).status, 401);
  const calls = mock(t, () => Response.json({ page_count: 3, workouts: [{ id: '1', description: 'private', media: [1], exercises: [{ title: 'A', notes: 'n', sets: [] }] }] }));
  const text = await (await call('/api/workouts?page=2', { headers: { Cookie: await cookie() } })).text();
  assert.equal(calls[0].i.headers.Authorization, 'Bearer acc'); assert.match(calls[0].u, /page=2&pageSize=10/); assert.ok(!/private|notes|media|acc/.test(text));
});
test('expired tokens are renewed and the new cookie is set', async (t) => {
  const calls = mock(t, (u) => u.includes('token') ? Response.json({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 }) : Response.json({ workouts: [] }));
  const r = await call('/api/workouts', { headers: { Cookie: await cookie(0) } });
  assert.equal(calls[1].i.headers.Authorization, 'Bearer new'); assert.match(r.headers.get('Set-Cookie'), /^session=/);
});
test('writes from other sites are blocked; ours are saved', async (t) => {
  const calls = mock(t, () => Response.json({ routine: { id: 'r1' } }));
  assert.equal((await call('/api/routines', await write({ Origin: 'https://evil.test' }))).status, 403); assert.equal(calls.length, 0);
  assert.deepEqual(await (await call('/api/routines', await write())).json(), { id: 'r1' });
  assert.equal(JSON.parse(calls[0].i.body).routine.folder_id, null);
});
test('bad routines are refused', () => {
  assert.equal(cleanRoutine({ title: 'x', exercises: [] }), null);
  assert.equal(cleanRoutine({ title: 'x', exercises: [{ exercise_template_id: 'a', sets: [{ weight_kg: -5 }] }] }), null);
  assert.equal(slim({}).exercises.length, 0);
});
test('works without a separate session secret', async () => {
  const e = { HEVY_CLIENT_ID: 'id', HEVY_CLIENT_SECRET: 'a' }, v = await seal(e, { a: 1 });
  assert.deepEqual(await unseal(e, v), { a: 1 }); assert.equal(await unseal({ ...e, HEVY_CLIENT_SECRET: 'b' }, v), null);
  const r = await worker.fetch(new Request(O + '/api/session', { headers: { Cookie: `session=${v}` } }), e);
  assert.deepEqual(await r.json(), { ready: true, connected: true });
});
test('routines are listed with only the needed fields', async (t) => {
  const calls = mock(t, () => Response.json({ page_count: 1, routines: [{ id: 'r', title: 'Legs', notes: 'private', exercises: [{ title: 'Squat', exercise_template_id: 'a', sets: [{ type: 'normal', rep_range: { start: 5, end: 8 } }] }] }] }));
  const d = await (await call('/api/routines?page=1', { headers: { Cookie: await cookie() } })).json();
  assert.match(calls[0].u, /routines\?page=1&pageSize=10/); assert.equal(d.routines[0].exercises[0].sets[0].rep_range.start, 5); assert.ok(!JSON.stringify(d).includes('private'));
});
test('a brief failure while renewing keeps the session; a refusal ends it', async (t) => {
  let status = 503; mock(t, () => new Response('{}', { status }));
  const go = async () => call('/api/workouts', { headers: { Cookie: await cookie(0) } });
  let r = await go(); assert.equal(r.status, 503); assert.equal(r.headers.get('Set-Cookie'), null);
  status = 400; r = await go(); assert.equal(r.status, 401); assert.match(r.headers.get('Set-Cookie'), /Max-Age=0/);
});
test('a renewed session survives a failed request, and network errors at sign-in go back to the page', async (t) => {
  mock(t, (u) => { if (u.includes('token')) return Response.json({ access_token: 'n', refresh_token: 'r2', expires_in: 3600 }); throw new Error('down'); });
  const r = await call('/api/workouts', { headers: { Cookie: await cookie(0) } });
  assert.equal(r.status, 502); assert.match(r.headers.get('Set-Cookie'), /^session=/);
});
test('sign-in survives Hevy being down', async (t) => {
  mock(t, () => { throw new Error('down'); });
  assert.match((await call('/auth/callback?code=c&state=g', { headers: { Cookie: 'state=g' } })).headers.get('Location'), /error=exchange/);
});
test('passes on how long Hevy wants us to wait', async (t) => {
  mock(t, () => new Response('{}', { status: 429, headers: { 'Retry-After': '7' } }));
  const r = await call('/api/workouts', { headers: { Cookie: await cookie() } }); assert.equal(r.status, 429); assert.equal(r.headers.get('Retry-After'), '7');
});

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slotlist-'));
const dbPath = path.join(dir, 't.db');
const servers = [], bases = [];

before(async () => {
  // Two servers on one database, to prove the rules do not depend on a single process.
  for (let i = 0; i < 2; i++) {
    const s = createApp({ dbPath, pollMs: 50 });
    await new Promise((r) => s.listen(0, r));
    servers.push(s);
    bases.push(`http://127.0.0.1:${s.address().port}`);
  }
});
after(() => {
  servers.forEach((s) => { s.closeAllConnections(); s.close(); });
  fs.rmSync(dir, { recursive: true, force: true });
});

// A "person" is a browser with its own cookie.
function person(server = 0) {
  let cookie = '';
  const req = async (url, method = 'GET', body) => {
    const res = await fetch(bases[server] + url, {
      method,
      headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    cookie ||= res.headers.get('set-cookie')?.split(';')[0] || '';
    const text = await res.text();
    return { status: res.status, text, data: text.startsWith('{') ? JSON.parse(text) : null };
  };
  req.cookie = () => cookie;
  req.init = () => req('/');
  return req;
}
async function newList(limit) {
  const organizer = person();
  const { data } = await organizer('/api/lists', 'POST', { title: 'Match', limit });
  return { organizer, api: `/api/lists/${data.id}` };
}
async function people(n) {
  const list = Array.from({ length: n }, (_, i) => person(i % 2));
  await Promise.all(list.map((p) => p.init()));
  return list;
}
const mine = (v) => [...v.confirmed, ...v.waitlist].find((e) => e.mine);

test('200 people join at once: nobody is lost and capacity holds', async () => {
  const { organizer, api } = await newList(20);
  const crowd = await people(200);
  const results = await Promise.all(crowd.map((p, i) => p(`${api}/entries`, 'POST', { name: `P${i}` })));
  assert.ok(results.every((r) => r.status === 200));
  const { data } = await organizer(api);
  assert.equal(data.confirmed.length, 20);
  assert.equal(data.waitlist.length, 180);
  assert.equal(new Set([...data.confirmed, ...data.waitlist].map((e) => e.name)).size, 200);
});

test('repeated and simultaneous requests create one entry', async () => {
  const { organizer, api } = await newList(5);
  const [p] = await people(1);
  await Promise.all(Array.from({ length: 50 }, (_, i) => p(`${api}/entries`, 'POST', { name: `Asha ${i}` })));
  assert.equal((await organizer(api)).data.confirmed.length, 1);
});

test('two people cannot take the same name, whatever the spacing or case', async () => {
  const { organizer, api } = await newList();
  const [a, b] = await people(2);
  const r = await Promise.all([
    a(`${api}/entries`, 'POST', { name: 'Priya S' }),
    b(`${api}/entries`, 'POST', { name: '  priya   s ' }),
  ]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await organizer(api)).data.confirmed.length, 1);
});

test('only the owner can edit or remove an entry, not even the organizer', async () => {
  const { organizer, api } = await newList(3);
  const [a, b] = await people(2);
  const id = mine((await a(`${api}/entries`, 'POST', { name: 'A' })).data.list).id;
  for (const other of [b, organizer]) {
    assert.equal((await other(`${api}/entries/${id}`, 'PATCH', { name: 'Hacked' })).status, 403);
    assert.equal((await other(`${api}/entries/${id}`, 'DELETE', {})).status, 403);
  }
  assert.equal((await a(`${api}/entries/${id}`, 'PATCH', { name: 'Anu' })).status, 200);
  assert.doesNotMatch((await b(api)).text, /owner|uid|adminKey/);
});

test('freed slots go to the waitlist in order, including simultaneous exits', async () => {
  const { organizer, api } = await newList(3);
  const crowd = await people(6);
  const ids = [];
  for (let i = 0; i < 6; i++)
    ids.push(mine((await crowd[i](`${api}/entries`, 'POST', { name: `N${i}` })).data.list).id);
  await Promise.all([0, 1].map((i) => crowd[i](`${api}/entries/${ids[i]}`, 'DELETE', {})));
  const { data } = await organizer(api);
  assert.deepEqual(data.confirmed.map((e) => e.name), ['N2', 'N3', 'N4']);
  assert.deepEqual(data.waitlist.map((e) => e.name), ['N5']);
});

test('limit: raising promotes, lowering below confirmed is refused, others are blocked', async () => {
  const { organizer, api } = await newList(1);
  const [a, b] = await people(2);
  await a(`${api}/entries`, 'POST', { name: 'A' });
  await b(`${api}/entries`, 'POST', { name: 'B' });
  assert.equal((await a(`${api}/limit`, 'PATCH', { limit: 9 })).status, 403);
  assert.equal((await organizer(`${api}/limit`, 'PATCH', { limit: 2 })).data.list.confirmed.length, 2);
  assert.equal((await organizer(`${api}/limit`, 'PATCH', { limit: 1 })).status, 409);
});

test('exports are organizer only, and the organizer link works elsewhere', async () => {
  const { organizer, api } = await newList(2);
  const [a, other] = await people(2);
  await a(`${api}/entries`, 'POST', { name: '=1+1' });
  assert.equal((await a(`${api}/export.csv`)).status, 403);
  assert.match((await organizer(`${api}/export.txt`)).text, /^\*Match\*\n\n1\. =1\+1\n2\. \n/);
  assert.match((await organizer(`${api}/export.csv`)).text, /"'=1\+1"/);
  const key = (await organizer(api)).data.adminKey;
  assert.equal((await other(`${api}/claim`, 'POST', { key: 'wrong' })).status, 403);
  await other(`${api}/claim`, 'POST', { key });
  assert.equal((await other(`${api}/export.csv`)).status, 200);
});

test('live updates reach a viewer connected to a different server', async () => {
  const { api } = await newList(2);
  const [watcher] = [person(1)];
  await watcher.init();
  const stop = new AbortController();
  const res = await fetch(`${bases[1]}${api}/events`, { headers: { cookie: watcher.cookie() }, signal: stop.signal });
  const reader = res.body.getReader();
  await reader.read(); // initial state
  const [a] = [person(0)];
  await a.init();
  await a(`${api}/entries`, 'POST', { name: 'Live Lata' });
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /Live Lata/);
  stop.abort();
});

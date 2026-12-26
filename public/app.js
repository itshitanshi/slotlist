const $ = (s) => document.querySelector(s);
const listId = location.pathname.match(/^\/l\/([\w-]+)$/)?.[1];
const api = `/api/lists/${listId}`;
let view = null, toastTimer;

function toast(msg) {
  $('#toast').textContent = msg;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 4000);
}

async function call(url, method = 'GET', body) {
  const res = await fetch(url, body && { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

// Disables the form's buttons while a request is in flight and reports errors.
function onSubmit(el, type, fn) {
  el.addEventListener(type, async (ev) => {
    ev.preventDefault();
    const buttons = el.matches('button') ? [el] : [...el.querySelectorAll('button')];
    buttons.forEach((b) => (b.disabled = true));
    try { await fn(); }
    catch (e) { toast(e instanceof TypeError ? 'No connection. Try again.' : e.message); }
    finally { buttons.forEach((b) => (b.disabled = false)); }
  });
}

// Storage can be unavailable in some private or in-app browsers.
const recent = () => { try { return JSON.parse(localStorage.getItem('recent')) || []; } catch { return []; } };
const remember = (v) => {
  try { localStorage.setItem('recent', JSON.stringify([{ id: v.id, title: v.title }, ...recent().filter((r) => r.id !== v.id)].slice(0, 10))); } catch {}
};

function row(number, text, cls) {
  const li = document.createElement('li');
  li.className = cls || '';
  const b = document.createElement('b');
  b.textContent = number;
  const s = document.createElement('span');
  s.textContent = text; // textContent: names are never treated as HTML
  li.append(b, s);
  return li;
}

function render(next) {
  if (view && next.version < view.version) return; // ignore out-of-order updates
  const wasWaiting = view?.waitlist.some((e) => e.mine);
  view = next;
  const { confirmed, waitlist, limit } = view;
  const all = [...confirmed, ...waitlist];
  const me = all.find((e) => e.mine);

  $('#list').hidden = false;
  document.title = `${view.title}: Slotlist`;
  $('#title').textContent = view.title;
  $('#details').textContent = view.details;
  $('#count').textContent = limit
    ? `${confirmed.length} of ${limit} slots filled${waitlist.length ? `, ${waitlist.length} waiting` : ''}`
    : `${confirmed.length} signed up`;

  const rows = confirmed.map((e, i) => row(i + 1, e.name + (e.mine ? ' (you)' : ''), e.mine && 'me'));
  if (limit && limit <= 100) for (let i = confirmed.length; i < limit; i++) rows.push(row(i + 1, 'Open', 'open'));
  $('#confirmed').replaceChildren(...rows);
  $('#waitlist').replaceChildren(...waitlist.map((e, i) => row(i + 1, e.name + (e.mine ? ' (you)' : ''), e.mine && 'me')));
  $('#waithead').hidden = !waitlist.length;

  $('#join').hidden = !!me;
  $('#join button').textContent = limit && all.length >= limit ? 'Join waitlist' : 'Join list';
  $('#mine').hidden = !me;
  if (me) {
    const w = waitlist.indexOf(me);
    $('#status').textContent = w >= 0
      ? `You are number ${w + 1} on the waitlist. You move up automatically.`
      : `You are confirmed at number ${confirmed.indexOf(me) + 1}.`;
    const input = $('#rename').elements.name;
    if (document.activeElement !== input) input.value = me.name; // don't overwrite typing
    if (wasWaiting && w < 0) toast('A slot opened. You are now confirmed.');
  }

  $('#organizer').hidden = !view.organizer;
  if (view.organizer) {
    const input = $('#limitform').elements.limit;
    if (document.activeElement !== input) input.value = limit ?? '';
    $('#csv').href = `${api}/export.csv`;
  }
  remember(view);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied.'); }
  catch {
    // Clipboard needs HTTPS. Show the text so it can be copied by hand.
    const box = $('#preview');
    box.value = text; box.hidden = false; box.select();
    toast('Select and copy the text below.');
    if (!view.organizer) prompt('Copy this link', text);
  }
}

async function startList() {
  const key = new URLSearchParams(location.hash.slice(1)).get('admin');
  try {
    render(await call(api));
    if (key) {
      history.replaceState(null, '', location.pathname); // keep the key out of copied URLs
      render((await call(`${api}/claim`, 'POST', { key })).list);
    }
  } catch (e) {
    toast(e.message);
    if (!view) return;
  }
  const live = (on) => { $('#live').hidden = false; $('#live').textContent = on ? '● Live' : 'Reconnecting…'; };
  (function connect() {
    const source = new EventSource(`${api}/events`);
    source.onopen = () => live(true);
    source.onmessage = (m) => render(JSON.parse(m.data));
    source.onerror = () => {
      live(false);
      // The browser retries by itself unless the server answered with an error (e.g. mid-redeploy).
      if (source.readyState === EventSource.CLOSED) setTimeout(connect, 3000);
    };
  })();

  const mine = () => [...view.confirmed, ...view.waitlist].find((e) => e.mine);
  onSubmit($('#join'), 'submit', async () => {
    render((await call(`${api}/entries`, 'POST', { name: $('#join').elements.name.value })).list);
  });
  onSubmit($('#rename'), 'submit', async () => {
    render((await call(`${api}/entries/${mine().id}`, 'PATCH', { name: $('#rename').elements.name.value })).list);
    toast('Name saved.');
  });
  onSubmit($('#leave'), 'click', async () => {
    if (!confirm('Leave this list? Your place goes to the next person.')) return;
    render((await call(`${api}/entries/${mine().id}`, 'DELETE', {})).list);
  });
  onSubmit($('#limitform'), 'submit', async () => {
    render((await call(`${api}/limit`, 'PATCH', { limit: $('#limitform').elements.limit.value })).list);
    toast('Limit updated.');
  });
  onSubmit($('#share'), 'click', async () => {
    const url = `${location.origin}/l/${listId}`;
    if (navigator.share) await navigator.share({ title: view.title, url }).catch(() => {});
    else await copy(url);
  });
  onSubmit($('#copytext'), 'click', async () => copy(await (await fetch(`${api}/export.txt`)).text()));
  onSubmit($('#adminlink'), 'click', async () => copy(`${location.origin}/l/${listId}#admin=${view.adminKey}`));
  onSubmit($('#pdf'), 'click', async () => downloadPdf(view));
}

function startHome() {
  $('#home').hidden = false;
  onSubmit($('#create'), 'submit', async () => {
    const data = Object.fromEntries(new FormData($('#create')));
    const { id } = await call('/api/lists', 'POST', data);
    location.href = `/l/${id}`;
  });
  const items = recent();
  if (!items.length) return;
  const h = document.createElement('h2');
  h.textContent = 'Your recent lists';
  const ul = document.createElement('ul');
  for (const r of items) {
    const a = Object.assign(document.createElement('a'), { href: `/l/${encodeURIComponent(r.id)}`, textContent: r.title });
    const li = document.createElement('li');
    li.append(a);
    ul.append(li);
  }
  $('#recent').replaceChildren(h, ul);
}

listId ? startList() : startHome();

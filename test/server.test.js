'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/server');
const { FakeAtem } = require('./helpers/fake-atem');

async function boot(extra) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-srv-')), 'settings.json');
  const app = createApp({ dataFile, port: 0, AtemClass: FakeAtem, ...extra });
  const { port } = await app.start();
  return { app, port, base: 'http://127.0.0.1:' + port };
}

async function rpc(base, method, args = [], headers = {}) {
  const res = await fetch(base + '/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ method, args })
  });
  let body = null;
  try {
    body = await res.json();
  } catch (e) {
    /* not json */
  }
  return { status: res.status, body };
}

function waitForConnected(app) {
  return new Promise((resolve) => {
    if (app.atem.connected) return resolve();
    app.atem.on('state', (s) => s.connected && resolve());
  });
}

test('serves the app files with correct types', async () => {
  const { app, base } = await boot();
  try {
    const html = await fetch(base + '/');
    assert.strictEqual(html.status, 200);
    assert.match(html.headers.get('content-type'), /text\/html/);
    assert.match(await html.text(), /StageTrellis/);
    const css = await fetch(base + '/styles.css');
    assert.match(css.headers.get('content-type'), /text\/css/);
    const js = await fetch(base + '/app.js');
    assert.match(js.headers.get('content-type'), /javascript/);
  } finally {
    await app.close();
  }
});

test('refuses to serve files outside the public folder', async () => {
  const { app, base } = await boot();
  try {
    for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json', '/..%5c..%5cpackage.json', '/../server/server.js']) {
      const res = await fetch(base + p);
      assert.strictEqual(res.status, 404, p);
    }
    assert.strictEqual((await fetch(base + '/nope.html')).status, 404);
  } finally {
    await app.close();
  }
});

test('rejects requests from other websites and other host names', async () => {
  const { app, base, port } = await boot();
  try {
    const foreign = await rpc(base, 'bootstrap', [], { Origin: 'http://evil.example' });
    assert.strictEqual(foreign.status, 403);
    const same = await rpc(base, 'bootstrap', [], { Origin: base });
    assert.strictEqual(same.status, 200);

    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/', headers: { Host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(status, 403);

    const wrongType = await fetch(base + '/rpc', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.strictEqual(wrongType.status, 415);
    assert.strictEqual((await fetch(base + '/rpc')).status, 405);
  } finally {
    await app.close();
  }
});

test('bootstrap, settings, reset', async () => {
  const { app, base } = await boot();
  try {
    const boot1 = await rpc(base, 'bootstrap');
    assert.ok(boot1.body.result.schema.length > 0);
    assert.ok(boot1.body.result.settings.multiview);

    assert.deepStrictEqual((await rpc(base, 'setSetting', ['multiview', 'frameRate', '30'])).body.result, { ok: true });
    assert.strictEqual(app.store.get('multiview', 'frameRate'), '30');
    const bad = (await rpc(base, 'setSetting', ['multiview', 'frameRate', '999'])).body.result;
    assert.strictEqual(bad.ok, false);

    await rpc(base, 'setSetting', ['switcher', 'tileClickAction', 'program']);
    await rpc(base, 'resetCategory', ['multiview']);
    assert.strictEqual(app.store.get('multiview', 'frameRate'), '60');
    assert.strictEqual(app.store.get('switcher', 'tileClickAction'), 'program');
    await rpc(base, 'resetAll');
    assert.strictEqual(app.store.get('switcher', 'tileClickAction'), 'preview');

    assert.strictEqual((await rpc(base, 'notAMethod')).status, 400);
    assert.strictEqual((await rpc(base, 'constructor')).status, 400);
  } finally {
    await app.close();
  }
});

test('ATEM commands go through and fail clearly when unknown', async () => {
  const { app, base } = await boot();
  try {
    await waitForConnected(app);
    assert.deepStrictEqual((await rpc(base, 'atem', ['program', { id: 3 }])).body.result, { ok: true });
    assert.deepStrictEqual(app.atem.atem.calls[0], ['changeProgramInput', 3, 0]);
    const bad = (await rpc(base, 'atem', ['bogus', {}])).body.result;
    assert.strictEqual(bad.ok, false);
    assert.match(bad.error, /Unknown ATEM command/);
    const m = (await rpc(base, 'metrics')).body.result;
    assert.ok(m.memoryMb > 0);
  } finally {
    await app.close();
  }
});

test('event stream delivers state and settings changes', async () => {
  const { app, base } = await boot();
  const controller = new AbortController();
  try {
    await waitForConnected(app);
    const res = await fetch(base + '/events', { signal: controller.signal });
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const read = async (until) => {
      const deadline = Date.now() + 3000;
      while (!until(text) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    };
    await rpc(base, 'setSetting', ['layout', 'showLog', false]);
    await rpc(base, 'atem', ['preview', { id: 4 }]);
    await read((t) => t.includes('event: settings:changed') && t.includes('event: atem:state'));
    assert.match(text, /event: settings:changed/);
    assert.match(text, /event: atem:state/);
    assert.match(text, /"preview":4/);
  } finally {
    controller.abort();
    await app.close();
  }
});

function rawGet(port, pathAndQuery, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathAndQuery, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('every response carries the security headers', async () => {
  const { app, port } = await boot();
  try {
    const r = await rawGet(port, '/', {});
    assert.strictEqual(r.status, 200);
    assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.strictEqual(r.headers['x-frame-options'], 'DENY');
    assert.strictEqual(r.headers['referrer-policy'], 'no-referrer');
    assert.strictEqual(r.headers['cross-origin-resource-policy'], 'same-origin');
    const missing = await rawGet(port, '/nope.js', {});
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.headers['x-content-type-options'], 'nosniff');
  } finally {
    await app.close();
  }
});

test('requests marked as coming from another site or port are refused', async () => {
  const { app, port } = await boot();
  try {
    for (const site of ['cross-site', 'same-site']) {
      const r = await rawGet(port, '/events', { 'Sec-Fetch-Site': site });
      assert.strictEqual(r.status, 403, site);
    }
    const res = await fetch('http://127.0.0.1:' + port + '/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ method: 'bootstrap', args: [] })
    });
    assert.strictEqual(res.status, 403);
  } finally {
    await app.close();
  }
});

test('LAN mode: other devices need the access key, this computer does not', async () => {
  const { app, port } = await boot({ lan: true, host: '127.0.0.1', accessKey: 'abcdef0123456789abcdef' });
  try {
    // Pretend to be another device: a Host header that is not localhost.
    const denied = await rawGet(port, '/', { Host: '192.168.1.20:' + port });
    assert.strictEqual(denied.status, 401);
    const wrong = await rawGet(port, '/?key=nope', { Host: '192.168.1.20:' + port });
    assert.strictEqual(wrong.status, 401);
    const good = await rawGet(port, '/?key=abcdef0123456789abcdef', { Host: '192.168.1.20:' + port });
    assert.strictEqual(good.status, 302);
    const cookie = String(good.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    const withCookie = await rawGet(port, '/', { Host: '192.168.1.20:' + port, Cookie: cookie.split(';')[0] });
    assert.strictEqual(withCookie.status, 200);
    const local = await rawGet(port, '/', { Host: 'localhost:' + port });
    assert.strictEqual(local.status, 200);
  } finally {
    await app.close();
  }
});

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('stills: only real pictures are accepted, served, selectable and removable', async () => {
  const { app, base } = await boot();
  try {
    const bad = await rpc(base, 'uploadStill', ['evil.png', Buffer.from('<script>alert(1)</script>').toString('base64')]);
    assert.strictEqual(bad.body.result.ok, false);
    const up = await rpc(base, 'uploadStill', ['Welcome.png', PNG_1PX]);
    assert.strictEqual(up.body.result.ok, true);
    const boot1 = (await rpc(base, 'bootstrap')).body.result;
    assert.strictEqual(boot1.stills.list.length, 1);
    assert.strictEqual(boot1.stills.activeId, boot1.stills.list[0].id);
    assert.strictEqual(boot1.stills.list[0].name, 'Welcome');
    const { id, ext } = boot1.stills.list[0];
    const img = await fetch(base + '/stills/' + id + '.' + ext);
    assert.strictEqual(img.status, 200);
    assert.strictEqual(img.headers.get('content-type'), 'image/png');
    assert.strictEqual((await fetch(base + '/stills/000000000000.png')).status, 404);
    assert.strictEqual((await fetch(base + '/stills/..%2Fsettings.json')).status, 404);
    const gone = await rpc(base, 'removeStill', [id]);
    assert.strictEqual(gone.body.result.ok, true);
    assert.strictEqual((await fetch(base + '/stills/' + id + '.' + ext)).status, 404);
  } finally {
    await app.close();
  }
});

test('stills: at most 8 are kept', async () => {
  const { app, base } = await boot();
  try {
    for (let i = 0; i < 8; i++) assert.strictEqual((await rpc(base, 'uploadStill', ['s' + i, PNG_1PX])).body.result.ok, true);
    assert.strictEqual((await rpc(base, 'uploadStill', ['one-too-many', PNG_1PX])).body.result.ok, false);
  } finally {
    await app.close();
  }
});

test('quit saves, replies, then asks the program to exit', async () => {
  let quit = 0;
  const { app, base } = await boot({ onQuit: () => quit++ });
  const r = await rpc(base, 'quit');
  assert.strictEqual(r.body.result.ok, true);
  assert.ok(fs.existsSync(app.store.file), 'settings written before exit');
  await new Promise((r2) => setTimeout(r2, 700));
  assert.strictEqual(quit, 1);
});

test('factory reset needs the typed word, deletes only our files, and exits', async () => {
  let quit = 0;
  const { app, base } = await boot({ onQuit: () => quit++ });
  const dir = path.dirname(app.store.file);
  await rpc(base, 'saveCameras', [[{ id: 'a', name: 'Cam A' }]]);
  app.store.flush();
  fs.mkdirSync(path.join(dir, 'stills'));
  fs.writeFileSync(path.join(dir, 'stills', 'aabbccddeeff.png'), 'x');
  fs.writeFileSync(path.join(dir, 'someone-elses.txt'), 'keep me');

  const bad = await rpc(base, 'factoryReset', ['reset']);
  assert.strictEqual(bad.body.result.ok, false);
  assert.ok(fs.existsSync(app.store.file), 'nothing deleted without the word');

  const events = [];
  const sse = await fetch(base + '/events');
  const reader = sse.body.getReader();
  (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      events.push(Buffer.from(value).toString());
    }
  })().catch(() => {});
  await new Promise((r) => setTimeout(r, 100));

  const ok = await rpc(base, 'factoryReset', ['RESET']);
  assert.strictEqual(ok.body.result.ok, true);
  assert.ok(!fs.existsSync(app.store.file), 'settings file gone');
  assert.ok(!fs.existsSync(path.join(dir, 'stills')), 'stills gone');
  assert.ok(fs.existsSync(path.join(dir, 'someone-elses.txt')), 'foreign file untouched');
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(events.join('').includes('factory-reset'), 'windows were told');
  assert.strictEqual(quit, 1);
  assert.ok(!fs.existsSync(app.store.file), 'nothing re-saved on the way out');
});

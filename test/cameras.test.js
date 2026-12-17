'use strict';
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ViscaClient, panTilt, zoom, home, preset } = require('../server/visca');
const { normalizeCameras, SettingsStore, isValidIPv4 } = require('../server/settings');
const { createApp } = require('../server/server');
const { FakeAtem } = require('./helpers/fake-atem');

const hex = (b) => Buffer.from(b).toString('hex');

test('visca: pan/tilt bytes', () => {
  assert.strictEqual(hex(panTilt(1, 0)), '81010601' + '18' + '01' + '02' + '03' + 'ff'); // full right, tilt stopped
  assert.strictEqual(hex(panTilt(-1, 1)), '81010601' + '18' + '14' + '01' + '01' + 'ff'); // full left and up
  assert.strictEqual(hex(panTilt(0, -1)), '81010601' + '01' + '14' + '03' + '02' + 'ff'); // down
  assert.strictEqual(hex(panTilt(0, 0)), '810106010101' + '0303' + 'ff'); // stop
  assert.strictEqual(hex(panTilt(5, -9)), hex(panTilt(1, -1))); // clamped
  assert.strictEqual(hex(panTilt('x', undefined)), hex(panTilt(0, 0))); // junk becomes stop
});

test('visca: zoom, home and preset bytes', () => {
  assert.strictEqual(hex(zoom(1)), '81010407' + '27' + 'ff');
  assert.strictEqual(hex(zoom(-1)), '81010407' + '37' + 'ff');
  assert.strictEqual(hex(zoom(0)), '81010407' + '00' + 'ff');
  assert.strictEqual(hex(home()), '81010604ff');
  assert.strictEqual(hex(preset('recall', 3)), '8101043f0203ff');
  assert.strictEqual(hex(preset('save', 15)), '8101043f010fff');
  assert.throws(() => preset('recall', 16));
  assert.throws(() => preset('recall', 'a'));
});

function listen() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const packets = [];
    socket.on('message', (m) => packets.push(Buffer.from(m)));
    socket.bind(0, '127.0.0.1', () => resolve({ socket, packets, port: socket.address().port }));
  });
}

async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}

test('visca: raw mode sends bare bytes over UDP', async () => {
  const { socket, packets, port } = await listen();
  const client = new ViscaClient();
  try {
    const cam = { name: 'A', ptz: { type: 'visca-raw', ip: '127.0.0.1', port } };
    await client.run(cam, 'move', { pan: 1, tilt: 0 });
    await client.run(cam, 'recall', { n: 2 });
    await waitFor(() => packets.length >= 2);
    assert.strictEqual(hex(packets[0]), '810106011801' + '0203' + 'ff');
    assert.strictEqual(hex(packets[1]), '8101043f0202ff');
  } finally {
    client.close();
    socket.close();
  }
});

test('visca: sony mode resets the sequence once, then numbers commands', async () => {
  const { socket, packets, port } = await listen();
  const client = new ViscaClient();
  try {
    const cam = { name: 'A', ptz: { type: 'visca-sony', ip: '127.0.0.1', port } };
    await client.run(cam, 'home');
    await client.run(cam, 'zoom', { v: 1 });
    await waitFor(() => packets.length >= 3);
    assert.strictEqual(hex(packets[0]), '0200' + '0001' + '00000000' + '01'); // reset
    assert.strictEqual(hex(packets[1]), '0100' + '0005' + '00000001' + '81010604ff');
    assert.strictEqual(hex(packets[2]), '0100' + '0006' + '00000002' + '81010407' + '27' + 'ff');
  } finally {
    client.close();
    socket.close();
  }
});

test('visca: stop sends pan/tilt stop and zoom stop; bad cameras are refused', async () => {
  const { socket, packets, port } = await listen();
  const client = new ViscaClient();
  try {
    const cam = { name: 'A', ptz: { type: 'visca-raw', ip: '127.0.0.1', port } };
    await client.run(cam, 'stop');
    await waitFor(() => packets.length >= 2);
    assert.strictEqual(hex(packets[0]), '810106010101' + '0303' + 'ff');
    assert.strictEqual(hex(packets[1]), '81010407' + '00' + 'ff');
    await assert.rejects(() => client.run({ name: 'B', ptz: { type: 'visca-raw', ip: '', port: 0 } }, 'home'), /No IP address/);
    await assert.rejects(() => client.run({ name: 'C', ptz: { type: 'none' } }, 'home'), /not set up/);
    await assert.rejects(() => client.run(cam, 'dance'), /Unknown camera action/);
  } finally {
    client.close();
    socket.close();
  }
});

test('cameras: validation and cleaning', () => {
  const ok = normalizeCameras([
    { id: 'cam-1', name: '  Wide  ', deviceId: 'abc', atemInput: 1, ptz: { type: 'visca-sony', ip: '192.168.1.50', port: '' } },
    { id: 'cam-2', name: '', ptz: { type: 'uvc' } },
    { id: 'cam-3', name: 'No motor', atemInput: 99, ptz: { type: 'bogus', ip: '1.1.1.1' } }
  ]);
  assert.deepStrictEqual(ok[0], { id: 'cam-1', name: 'Wide', deviceId: 'abc', atemInput: 1, ptz: { type: 'visca-sony', ip: '192.168.1.50', port: 0 } });
  assert.strictEqual(ok[1].name, 'Camera 2');
  assert.deepStrictEqual(ok[2].ptz, { type: 'none', ip: '', port: 0 });
  assert.strictEqual(ok[2].atemInput, 0);

  assert.throws(() => normalizeCameras('nope'));
  assert.throws(() => normalizeCameras([{ id: 'Bad Id' }]));
  assert.throws(() => normalizeCameras([{ id: 'a' }, { id: 'a' }]), /Duplicate/);
  assert.throws(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: 'camera.local' } }]), /IP address/);
  assert.throws(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: '239.1.1.1' } }]), /IP address/);
  assert.throws(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: '10.0.0.1', port: 70000 } }]), /port/);
  assert.doesNotThrow(() => normalizeCameras([{ id: 'a', ptz: { type: 'visca-raw', ip: '' } }])); // IP can be filled in later
  assert.throws(() => normalizeCameras(Array.from({ length: 13 }, (_, i) => ({ id: 'c' + i }))), /At most 12/);
  assert.ok(isValidIPv4('192.168.10.240'));
  assert.ok(!isValidIPv4('256.1.1.1'));
  assert.ok(!isValidIPv4('0.0.0.0'));
});

test('cameras: saved to disk, not touched by reset all, damaged list ignored', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cam-')), 's.json');
  const a = new SettingsStore(file);
  a.setCameras([{ id: 'cam-1', name: 'Wide', ptz: { type: 'none' } }]);
  a.resetAll();
  assert.strictEqual(a.getCameras().length, 1);
  a.flush();
  assert.strictEqual(new SettingsStore(file).getCameras()[0].name, 'Wide');

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.cameras = [{ id: 'BAD ID' }];
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.deepStrictEqual(new SettingsStore(file).getCameras(), []);
});

test('settings: range fields clamp to bounds and snap to steps', () => {
  const s = new SettingsStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-r-')), 's.json'));
  assert.strictEqual(s.get('ptz', 'speed'), 5);
  s.set('ptz', 'speed', 7);
  assert.strictEqual(s.get('ptz', 'speed'), 7);
  assert.throws(() => s.set('ptz', 'speed', 11));
  assert.throws(() => s.set('ptz', 'speed', 'fast'));
});

async function boot(extra) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-srv-')), 'settings.json');
  const app = createApp({ dataFile, port: 0, AtemClass: FakeAtem, autoConnect: false, ...extra });
  const { port } = await app.start();
  return { app, base: 'http://127.0.0.1:' + port };
}

async function rpc(base, method, args = []) {
  const res = await fetch(base + '/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }) });
  return (await res.json()).result;
}

test('server: saveCameras and ptz only reach saved network cameras', async () => {
  const sent = [];
  const { app, base } = await boot({ visca: { run: async (cam, action, args) => sent.push([cam.id, action, args]), close() {} } });
  try {
    assert.deepStrictEqual((await rpc(base, 'bootstrap')).cameras, []);
    const bad = await rpc(base, 'saveCameras', [[{ id: 'a', ptz: { type: 'visca-raw', ip: 'nope' } }]]);
    assert.strictEqual(bad.ok, false);

    const saved = await rpc(base, 'saveCameras', [
      [
        { id: 'net', name: 'Net', ptz: { type: 'visca-raw', ip: '192.168.1.60' } },
        { id: 'usb', name: 'USB', ptz: { type: 'uvc' } }
      ]
    ]);
    assert.deepStrictEqual(saved, { ok: true });
    assert.strictEqual((await rpc(base, 'bootstrap')).cameras.length, 2);

    assert.deepStrictEqual(await rpc(base, 'ptz', ['net', 'move', { pan: 0.5, tilt: 0 }]), { ok: true });
    assert.deepStrictEqual(sent[0], ['net', 'move', { pan: 0.5, tilt: 0 }]);
    assert.strictEqual((await rpc(base, 'ptz', ['usb', 'move', {}])).ok, false); // USB cameras are driven in the browser
    assert.strictEqual((await rpc(base, 'ptz', ['ghost', 'move', {}])).ok, false);
    assert.strictEqual(sent.length, 1);
  } finally {
    await app.close();
  }
});

test('server: ptz reports camera errors to the caller', async () => {
  const { app, base } = await boot({ visca: { run: async () => { throw new Error('No IP address is set for Net'); }, close() {} } });
  try {
    await rpc(base, 'saveCameras', [[{ id: 'net', name: 'Net', ptz: { type: 'visca-raw' } }]]);
    const r = await rpc(base, 'ptz', ['net', 'home']);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /No IP address/);
  } finally {
    await app.close();
  }
});

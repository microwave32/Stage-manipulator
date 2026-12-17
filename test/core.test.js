'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SettingsStore, SCHEMA, allDefaults } = require('../server/settings');
const { AtemManager } = require('../server/atem');
const { FakeAtem } = require('./helpers/fake-atem');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-')), 'settings.json');
}

test('settings: defaults, set, validation', () => {
  const s = new SettingsStore(tmpFile());
  assert.deepStrictEqual(s.getAll(), allDefaults());
  s.set('multiview', 'frameRate', '30');
  assert.strictEqual(s.get('multiview', 'frameRate'), '30');
  assert.throws(() => s.set('multiview', 'frameRate', '999'));
  assert.throws(() => s.set('nope', 'x', 1));
  assert.throws(() => s.set('connection', 'autoConnect', 'yes'));
});

test('settings: reset one category leaves the others alone', () => {
  const s = new SettingsStore(tmpFile());
  s.set('multiview', 'frameRate', '30');
  s.set('switcher', 'tileClickAction', 'program');
  s.resetCategory('multiview');
  assert.strictEqual(s.get('multiview', 'frameRate'), '60');
  assert.strictEqual(s.get('switcher', 'tileClickAction'), 'program');
  assert.throws(() => s.resetCategory('nope'));
});

test('settings: reset all restores every default', () => {
  const s = new SettingsStore(tmpFile());
  s.set('switcher', 'tileClickAction', 'program');
  s.set('layout', 'showAudio', false);
  s.resetAll();
  assert.deepStrictEqual(s.getAll(), allDefaults());
});

test('settings: persist to disk and ignore bad saved values', () => {
  const file = tmpFile();
  const a = new SettingsStore(file);
  a.set('connection', 'atemIp', '10.0.0.5');
  a.flush();
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.settings.multiview.frameRate = 'banana';
  fs.writeFileSync(file, JSON.stringify(raw));
  const b = new SettingsStore(file);
  assert.strictEqual(b.get('connection', 'atemIp'), '10.0.0.5');
  assert.strictEqual(b.get('multiview', 'frameRate'), '60');
});

test('settings: survives a corrupt settings file', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{not json');
  assert.deepStrictEqual(new SettingsStore(file).getAll(), allDefaults());
});

test('settings: every select default is one of its options', () => {
  for (const cat of SCHEMA) {
    for (const f of cat.fields) {
      if (f.type === 'select') assert.ok(f.options.some((o) => o[0] === f.default), cat.id + '.' + f.key);
    }
  }
});

function connected() {
  const m = new AtemManager({ AtemClass: FakeAtem });
  m.on('log', () => {});
  return new Promise((resolve) => {
    m.on('state', (s) => s.connected && resolve(m));
    m.connect('1.2.3.4');
  });
}

test('atem: snapshot reads inputs, switcher, keys, macros, audio', async () => {
  const m = await connected();
  const s = m.snapshot();
  assert.strictEqual(s.connected, true);
  assert.deepStrictEqual(s.inputs.map((i) => i.id), [1, 2, 3, 4]);
  assert.strictEqual(s.me.program, 1);
  assert.strictEqual(s.me.preview, 2);
  assert.strictEqual(s.me.rate, 30);
  assert.deepStrictEqual(s.dsk, [{ onAir: true, inTransition: false }, { onAir: false, inTransition: false }]);
  assert.deepStrictEqual(s.macros, [{ index: 0, name: 'Start' }]);
  assert.deepStrictEqual(s.audio.map((a) => [a.id, a.name, a.gain, a.mixOption]), [[1, 'CAM1', -6, 1], [2, 'CAM2', 0, 1], [1001, 'MIC 1', 0, 0]]);
});

test('atem: commands call the library with clamped values', async () => {
  const m = await connected();
  await m.command('program', { id: 2 });
  await m.command('cut');
  await m.command('rate', { frames: 9999, style: 0 });
  await m.command('audioGain', { id: 1, gain: 50 });
  await m.command('audioMix', { id: 1001, mixOption: 1 });
  const calls = m.atem.calls;
  assert.deepStrictEqual(calls[0], ['changeProgramInput', 2, 0]);
  assert.deepStrictEqual(calls[1], ['cut', 0]);
  assert.deepStrictEqual(calls[2], ['setMixTransitionSettings', { rate: 250 }, 0]);
  assert.deepStrictEqual(calls[3], ['setClassicAudioMixerInputProps', 1, { gain: 6 }]);
  assert.deepStrictEqual(calls[4], ['setClassicAudioMixerInputProps', 1001, { mixOption: 1 }]);
  await assert.rejects(() => m.command('bogus'));
});

test('atem: commands fail clearly when not connected', async () => {
  const m = new AtemManager({ AtemClass: FakeAtem });
  await assert.rejects(() => m.command('cut'), /Not connected/);
});

test('atem: take puts the source on Preview then runs Auto, and skips the source already on air', async () => {
  const m = await connected();
  m.atem.calls.length = 0;
  const onAir = m.snapshot().me.program;
  await m.command('take', { id: onAir });
  assert.ok(!m.atem.calls.some((c) => c[0] === 'autoTransition'));
  const other = m.snapshot().me.preview === onAir ? onAir + 1 : m.snapshot().me.preview;
  await m.command('take', { id: other });
  const names = m.atem.calls.map((c) => c[0]);
  assert.ok(names.indexOf('changePreviewInput') < names.indexOf('autoTransition'));
});

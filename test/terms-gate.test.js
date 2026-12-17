'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ACCEPTANCE_KEY, TERMS_VERSION, readAcceptance, saveAcceptance } = require('../public/terms-gate');

function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); }
  };
}

test('terms acceptance is saved with its version and timestamp', () => {
  const store = memoryStorage();
  const record = saveAcceptance(store, '2026-12-10T12:00:00.000Z');
  assert.deepStrictEqual(record, { version: TERMS_VERSION, acceptedAt: '2026-12-10T12:00:00.000Z' });
  assert.deepStrictEqual(readAcceptance(store), record);
  assert.ok(store.getItem(ACCEPTANCE_KEY));
});

test('missing, malformed, stale-version and invalid-date acceptance records are rejected', () => {
  const store = memoryStorage();
  assert.strictEqual(readAcceptance(store), null);
  store.setItem(ACCEPTANCE_KEY, '{');
  assert.strictEqual(readAcceptance(store), null);
  store.setItem(ACCEPTANCE_KEY, JSON.stringify({ version: 'old', acceptedAt: '2026-12-10T12:00:00.000Z' }));
  assert.strictEqual(readAcceptance(store), null);
  store.setItem(ACCEPTANCE_KEY, JSON.stringify({ version: TERMS_VERSION, acceptedAt: 'yesterday maybe' }));
  assert.strictEqual(readAcceptance(store), null);
});

test('a storage failure is handled without claiming that acceptance was persisted', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.strictEqual(readAcceptance(broken), null);
  assert.throws(() => saveAcceptance(broken), /blocked/);
});

test('application scripts stay unloaded until the user checks and accepts', () => {
  const values = new Map();
  const store = { getItem(key) { return values.get(key) || null; }, setItem(key, value) { values.set(key, String(value)); } };
  const listeners = new Map();
  const scripts = [];
  const classes = new Set();
  const gate = { hidden: false, classList: { add(name) { classes.add(name); } } };
  const app = { hidden: true };
  const checkbox = { checked: false, disabled: false, addEventListener(name, fn) { listeners.set('checkbox:' + name, fn); } };
  const acceptButton = { disabled: true, textContent: '', addEventListener(name, fn) { listeners.set('button:' + name, fn); } };
  const status = { hidden: true, textContent: '', classList: { toggle() {} } };
  const elements = { 'terms-gate': gate, app, 'terms-checkbox': checkbox, 'terms-accept': acceptButton, 'terms-status': status };
  const doc = {
    getElementById(id) { return elements[id] || null; },
    createElement(tag) { assert.strictEqual(tag, 'script'); return { src: '', onload: null, onerror: null }; },
    body: { appendChild(script) { scripts.push(script); } }
  };
  const window = { document: doc, localStorage: store, sessionStorage: store, addEventListener(name, fn) { listeners.set('window:' + name, fn); }, setTimeout() {} };
  const source = fs.readFileSync(path.join(__dirname, '../public/terms-gate.js'), 'utf8');
  vm.runInNewContext(source, { window });

  assert.strictEqual(acceptButton.disabled, true);
  assert.strictEqual(scripts.length, 0);
  checkbox.checked = true;
  listeners.get('checkbox:change')();
  assert.strictEqual(acceptButton.disabled, false);
  listeners.get('button:click')();
  assert.strictEqual(readAcceptance(store).version, TERMS_VERSION);
  assert.strictEqual(scripts.length, 1);
  assert.strictEqual(scripts[0].src, 'hub-client.js');
});

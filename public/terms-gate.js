'use strict';
/** First-run terms screen. The application modules are not loaded until acceptance is recorded. */
(function (root) {
  const ACCEPTANCE_KEY = 'stageTrellis.termsAcceptance';
  const TERMS_VERSION = '1';
  const APP_SCRIPTS = [
    'hub-client.js', 'panels.js', 'virtual.js', 'streams.js', 'cameras.js', 'ptz.js',
    'joystick.js', 'cameras-panels.js', 'windows.js', 'settings-ui.js',
    'camera-settings.js', 'stills-settings.js', 'system.js', 'pro.js', 'app.js'
  ];

  function readAcceptance(storage) {
    if (!storage) return null;
    try {
      const value = JSON.parse(storage.getItem(ACCEPTANCE_KEY) || 'null');
      if (!value || value.version !== TERMS_VERSION || typeof value.acceptedAt !== 'string' || !Number.isFinite(Date.parse(value.acceptedAt))) return null;
      return value;
    } catch (_) { return null; }
  }

  function saveAcceptance(storage, date = new Date()) {
    if (!storage) throw new Error('Browser storage is unavailable');
    const record = { version: TERMS_VERSION, acceptedAt: new Date(date).toISOString() };
    storage.setItem(ACCEPTANCE_KEY, JSON.stringify(record));
    return record;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ACCEPTANCE_KEY, TERMS_VERSION, readAcceptance, saveAcceptance };
    return;
  }
  if (!root.document) return;

  const doc = root.document;
  const gate = doc.getElementById('terms-gate');
  const app = doc.getElementById('app');
  const checkbox = doc.getElementById('terms-checkbox');
  const acceptButton = doc.getElementById('terms-accept');
  const status = doc.getElementById('terms-status');
  if (!gate || !app || !checkbox || !acceptButton || !status) return;

  function storage(name) {
    try { return root[name]; } catch (_) { return null; }
  }

  function showStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('error', isError);
    status.hidden = !message;
  }

  function showLoading(message) {
    gate.classList.add('is-loading');
    checkbox.disabled = true;
    acceptButton.disabled = true;
    acceptButton.textContent = 'Opening StageTrellis…';
    showStatus(message || 'Loading the app…');
  }

  function loadApplication() {
    if (!gate.hidden) showLoading('Loading StageTrellis…');
    app.hidden = false;
    const ready = new Promise((resolve) => root.addEventListener('commandhub:ready', resolve, { once: true }));
    let index = 0;
    function next() {
      if (index >= APP_SCRIPTS.length) {
        const timeout = new Promise((resolve) => root.setTimeout(() => resolve(false), 12000));
        Promise.race([ready.then(() => true), timeout]).then((isReady) => {
          if (isReady) gate.hidden = true;
          else if (gate.hidden) doc.body.textContent = 'StageTrellis did not finish starting. Check that its program window is still open, then reload this page.';
          else showStatus('StageTrellis did not finish starting. Check that its local server is running, then reload this page.', true);
        });
        return;
      }
      const filename = APP_SCRIPTS[index++];
      const script = doc.createElement('script');
      script.src = filename;
      script.onload = next;
      script.onerror = () => {
        app.hidden = true;
        showStatus('StageTrellis could not load ' + filename + '. Check the local server and reload this page.', true);
      };
      doc.body.appendChild(script);
    }
    next();
  }

  function priorAcceptance() {
    return readAcceptance(storage('localStorage')) || readAcceptance(storage('sessionStorage'));
  }

  const prior = priorAcceptance();
  if (prior) {
    gate.hidden = true; // already accepted: no flash of the Agreement
    app.hidden = false;
    loadApplication();
  } else {
    checkbox.addEventListener('change', () => { acceptButton.disabled = !checkbox.checked; });
    acceptButton.addEventListener('click', () => {
      if (!checkbox.checked) return;
      acceptButton.disabled = true;
      let saved = false;
      try { saveAcceptance(storage('localStorage')); saved = true; } catch (_) {}
      if (!saved) {
        try { saveAcceptance(storage('sessionStorage')); saved = true; } catch (_) {}
      }
      if (!saved) {
        showStatus('This browser could not save the acceptance record. Enable browser storage and try again.', true);
        acceptButton.disabled = false;
        return;
      }
      loadApplication();
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);

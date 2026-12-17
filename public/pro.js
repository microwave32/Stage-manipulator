'use strict';
/**
 * Operator safety and awareness: panel lock, on-air indicator, shortcut map,
 * connection-loss banner, and the Health page with a one-click support bundle.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;

  // ---------------------------------------------------------------- on-air pill
  let pillEl, pillText;
  Hub.proOnAirPill = () => {
    pillText = h('span', { class: 'onair-text' }, '');
    pillEl = h('div', { class: 'onair', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'onair-dot', 'aria-hidden': 'true' }), pillText);
    pillEl.hidden = true;
    return pillEl;
  };

  // ---------------------------------------------------------------- connection loss banner
  let bannerEl, lostSince = 0, wasConnected = false, bannerTimer = 0;
  function paintBanner() {
    if (!bannerEl || !lostSince) return;
    const s = Math.floor((Date.now() - lostSince) / 1000);
    bannerEl.textContent = 'Lost connection to the ATEM ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' ago. Reconnecting automatically. Your picture on air is not affected by this program.';
  }
  function setBanner(on) {
    if (on && !bannerEl) {
      bannerEl = h('div', { class: 'conn-banner', role: 'alert' });
      document.body.prepend(bannerEl);
      bannerTimer = setInterval(paintBanner, 1000);
    }
    if (!on && bannerEl) {
      clearInterval(bannerTimer);
      bannerEl.remove();
      bannerEl = null;
    }
    if (on) paintBanner();
  }

  Hub.proUpdate = (snap) => {
    if (!snap) return;
    // on-air pill
    if (pillEl) {
      const me = snap.me;
      const ok = !!(snap.connected && me);
      pillEl.hidden = !ok;
      if (ok) {
        const name = (id) => {
          const i = (snap.inputs || []).find((x) => x.id === id);
          return i ? i.longName || i.shortName : 'Input ' + id;
        };
        pillEl.classList.toggle('mixing', !!me.inTransition);
        pillText.textContent = me.inTransition ? 'MIXING to ' + name(me.preview) : 'ON AIR: ' + name(me.program) + (me.preview !== me.program ? '  |  NEXT: ' + name(me.preview) : '');
      }
    }
    // connection loss (real ATEM only, and only after it had been connected)
    const virtual = Hub.isVirtual && Hub.isVirtual();
    const real = !virtual && !snap.virtual;
    if (real && snap.connected) {
      wasConnected = true;
      lostSince = 0;
      setBanner(false);
    } else if (real && wasConnected && !snap.connected) {
      if (!lostSince) lostSince = Date.now();
      setBanner(true);
    }
  };

  // ---------------------------------------------------------------- lock
  let lockBtn, shield;
  Hub.setLocked = (on) => {
    Hub.locked = on;
    document.body.classList.toggle('is-locked', on);
    if (lockBtn) {
      lockBtn.textContent = on ? 'Unlock' : 'Lock';
      lockBtn.classList.toggle('active', on);
      lockBtn.setAttribute('aria-pressed', String(on));
    }
    if (on && !shield) {
      shield = h('div', { class: 'lock-shield', role: 'alert' }, h('div', { class: 'lock-note' }, 'Panel locked. Nothing can be switched until you press Unlock (top right).'));
      document.body.append(shield);
    }
    if (!on && shield) {
      shield.remove();
      shield = null;
    }
  };
  Hub.proLockButton = () => {
    lockBtn = h('button', { class: 'btn small lock-btn', type: 'button', title: 'Lock the panel so nothing can be changed by accident', onclick: () => Hub.setLocked(!Hub.locked) }, 'Lock');
    return lockBtn;
  };

  // ---------------------------------------------------------------- shortcut map
  const SHORTCUTS = [
    ['1 - 9', 'Send input to Preview'],
    ['Shift + 1 - 9', 'Switch input to Program (uses your transition)'],
    ['Space', 'Cut'],
    ['Enter', 'Auto transition'],
    ['?', 'Show this list'],
    ['Esc', 'Close windows / open Settings'],
    ['Lock button', 'Locks every control until you unlock']
  ];
  function openKeys() {
    if (document.querySelector('.keys-overlay')) return;
    const close = () => ov.remove();
    const ov = h(
      'div',
      { class: 'overlay keys-overlay', role: 'dialog', 'aria-label': 'Keyboard shortcuts', onclick: (e) => e.target === ov && close() },
      h(
        'div',
        { class: 'modal keys-modal' },
        h('div', { class: 'pane-head' }, h('h3', null, 'Keyboard shortcuts'), h('button', { class: 'btn small', type: 'button', onclick: close }, 'Close')),
        h('table', { class: 'keys-table' }, ...SHORTCUTS.map(([k, d]) => h('tr', null, h('td', null, h('kbd', null, k)), h('td', null, d)))),
        h('p', { class: 'hint' }, 'Shortcuts can be turned off in Settings > Switcher.')
      )
    );
    document.body.append(ov);
  }
  Hub.proKeysButton = () => h('button', { class: 'btn small', type: 'button', title: 'Keyboard shortcuts (?)', onclick: openKeys }, 'Keys');
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key === '?' && !(t && /INPUT|SELECT|TEXTAREA/.test(t.tagName))) {
      openKeys();
      e.preventDefault();
    } else if (e.key === 'Escape') {
      const k = document.querySelector('.keys-overlay');
      if (k) k.remove();
    }
  });

  // ---------------------------------------------------------------- health + support bundle
  function bundle() {
    const s = JSON.parse(JSON.stringify(Hub.settings || {}));
    if (s.connection) delete s.connection.accessKey;
    const snap = Hub.currentSnap() || {};
    return JSON.stringify(
      {
        app: 'StageTrellis ' + (Hub.version || ''),
        created: new Date().toISOString(),
        browser: navigator.userAgent,
        screen: screen.width + 'x' + screen.height + ' @' + (window.devicePixelRatio || 1) + 'x',
        mode: Hub.isVirtual && Hub.isVirtual() ? 'virtual switcher' : 'ATEM',
        atem: { connected: !!snap.connected, model: snap.model || null, error: snap.error || null },
        cameras: (Hub.cams && Hub.cams.list ? Hub.cams.list() : []).map((c) => ({ name: c.name, ptz: c.ptz && c.ptz.type })),
        settings: s,
        log: (Hub.logs || []).slice(-300)
      },
      null,
      2
    );
  }
  Hub.renderHealthPane = () => {
    const snap = Hub.currentSnap() || {};
    const row = (k, v) => h('tr', null, h('th', null, k), h('td', null, String(v)));
    const virtual = Hub.isVirtual && Hub.isVirtual();
    const mem = performance && performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) + ' MB' : 'not reported by this browser';
    const status = h('div', { class: 'hint', role: 'status' });
    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Health')),
      h(
        'table',
        { class: 'health-table' },
        row('Program version', Hub.version || 'unknown'),
        row('Mode', virtual ? 'Virtual switcher (no ATEM needed)' : 'ATEM'),
        row('ATEM', snap.connected ? (snap.model || 'ATEM') + ' - connected' : snap.error ? 'Not found: ' + snap.error : 'Not connected'),
        row('Cameras set up', Hub.cams && Hub.cams.list ? Hub.cams.list().length : 0),
        row('Browser memory in use', mem),
        row('Screen', screen.width + 'x' + screen.height + ' at ' + (window.devicePixelRatio || 1) + 'x'),
        row('Log lines kept', (Hub.logs || []).length)
      ),
      h('div', { class: 'pane-head' }, h('h3', null, 'Support bundle')),
      h('div', { class: 'hint' }, 'Saves one file with your settings (the access key is left out), camera names and the activity log. Send it along when you ask for help. It does not contain video or passwords.'),
      h(
        'div',
        { class: 'field' },
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () => {
              const url = URL.createObjectURL(new Blob([bundle()], { type: 'application/json' }));
              const a = h('a', { href: url, download: 'stagetrellis-support-' + new Date().toISOString().slice(0, 10) + '.json' });
              document.body.append(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(url), 2000);
              status.textContent = 'Saved to your Downloads folder.';
            }
          },
          'Download support bundle'
        ),
        status
      )
    ];
  };
})();

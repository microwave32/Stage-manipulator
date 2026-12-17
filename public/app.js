'use strict';
/**
 * App shell. Runs in every browser window:
 *   /                   -> the full hub (all panels the Layout settings allow)
 *   /?panel=<name>      -> a single panel popped out to another monitor
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;
  const hub = window.hub;

  const params = new URLSearchParams(location.search);
  const windowKey = params.get('panel') || 'main';
  const isMain = windowKey === 'main';

  const VISIBILITY_KEY = { multiview: 'showMultiview', cameras: 'showCameras', ptz: 'showPtz', switcher: 'showSwitcher', keys: 'showKeys', audio: 'showAudio', log: 'showLog' };

  const slots = {}; // panel name -> { el, panel }
  let chipDot = null;
  let chipText = null;
  let readoutEl = null;
  let readoutTimer = null;
  let layoutSelect = null;
  let banner = null;
  let welcomeEl = null;
  const readout = { cpu: null, memoryMb: null, stats: new Map(), shown: '' };
  const STATS_FRESH_MS = 7000;

  // ---------------------------------------------------------------- shared helpers
  Hub.log = function (level, message) {
    const entry = { time: Date.now(), level, message };
    Hub.logs.push(entry);
    if (Hub.logs.length > 200) Hub.logs.shift();
    for (const s of Object.values(slots)) if (s.panel && s.panel.add) s.panel.add(entry);
  };

  // The multiview source decides what "the switcher" is: the real ATEM, or the built-in virtual one.
  Hub.isVirtual = () => !!(Hub.settings && Hub.settings.multiview.mode === 'cameras');
  Hub.currentSnap = () => (Hub.isVirtual() && Hub.virtual ? Hub.virtual.snapshot() : Hub.snapshot);
  // Stills: pictures uploaded in Settings > Stills, shown by the STILL button.
  Hub.STILL_VIRTUAL = 100; // the virtual switcher's STILL input
  Hub.STILL_ATEM = 3010; // an ATEM's Media Player 1
  let stills = { list: [], activeId: '' };
  const stillCallbacks = new Set();
  Hub.stills = () => stills;
  Hub.activeStill = () => {
    const s = stills.list.find((x) => x.id === stills.activeId);
    return s ? { id: s.id, name: s.name, url: '/stills/' + s.id + '.' + s.ext } : null;
  };
  Hub.stillLabel = () => (Hub.activeStill() ? Hub.activeStill().name : 'No still');
  Hub.onStills = (cb) => (stillCallbacks.add(cb), () => stillCallbacks.delete(cb));
  Hub.setStills = (value) => {
    stills = value || { list: [], activeId: '' };
    stillCallbacks.forEach((cb) => cb(stills));
    if (Hub.settings) forEachPanel((p) => p.update(Hub.currentSnap()));
    Hub.refreshSettingsUI();
  };

  let pendingPrefs = false; // transition choices made while no ATEM was connected

  Hub.send = (name, args) => {
    if (Hub.locked) return Promise.resolve({ ok: false, error: 'Panel is locked' });
    // Picking a Program source uses the chosen transition (Mix, Dip, Wipe, DVE...) unless the user turned that off.
    if (name === 'program' && args && args.id !== undefined && Hub.settings.switcher.transitionOnProgram !== false) name = 'take';
    if (Hub.isVirtual()) {
      Hub.virtual.command(name, args);
      return Promise.resolve({ ok: true });
    }
    if (!(Hub.snapshot && Hub.snapshot.connected) && (name === 'style' || name === 'rate')) {
      pendingPrefs = true;
      Hub.virtual.command(name, args);
      return Promise.resolve({ ok: true });
    }
    return hub.atem(name, args);
  };

  Hub.atemWaitingMessage = (snap) => {
    const c = Hub.settings.connection;
    const ip = String(c.atemIp || '').trim();
    if (!ip) return 'No ATEM IP address is set yet. Enter it in Connection settings and StageTrellis will connect. The factory address is 192.168.10.240.';
    if (!c.autoConnect && !(snap && snap.error)) return 'Automatic connection is off. Open Connection settings and press Connect now.';
    if (snap && snap.error) return 'No ATEM found at ' + ip + ' yet. StageTrellis keeps looking every few seconds and connects by itself as soon as one answers. Check that the ATEM is powered on, on the same network as this computer, and that this IP address is right. You can still choose a transition style and length below.';
    return 'Looking for the ATEM at ' + ip + '...';
  };

  function virtualInputs() {
    const n = Math.max(1, Math.min(8, Number(Hub.settings.multiview.boxCount) || 4));
    const cams = Hub.cams.list();
    const list = Array.from({ length: n }, (_, k) => {
      const cam = cams.find((c) => c.atemInput === k + 1);
      return { id: k + 1, shortName: cam ? cam.name.slice(0, 8) : 'IN ' + (k + 1), longName: cam ? cam.name : 'No camera' };
    });
    list.push({ id: Hub.STILL_VIRTUAL, shortName: 'STILL', longName: Hub.stillLabel() });
    return list;
  }

  function refreshVirtual() {
    if (Hub.virtual) Hub.virtual.setInputs(virtualInputs());
  }

  function onVirtualChange() {
    const snap = Hub.currentSnap();
    updateChip(snap);
    Hub.proUpdate(snap);
    forEachPanel((p) => p.update(snap));
    paintWelcome();
  }

  const ctx = {
    isPopout: !isMain,
    send: (name, args) => Hub.send(name, args),
    settings: () => Hub.settings,
    log: (level, message) => Hub.log(level, message),
    openPopOut: (panel) => openPopOutDialog(panel),
    tileClick: (id) => Hub.send(Hub.settings.switcher.tileClickAction === 'program' ? 'program' : 'preview', { id })
  };

  function forEachPanel(fn) {
    for (const s of Object.values(slots)) if (s.panel) fn(s.panel);
  }

  // ---------------------------------------------------------------- pop-out dialog
  async function openPopOutDialog(panel) {
    // Asking for the monitor list is what makes the browser offer the "window management" permission.
    const displays = await Hub.windows.displays();
    const select = h('select', { id: 'po-display' });
    if (!displays.length) select.append(h('option', { value: '' }, 'Open a window (then drag it to the screen you want)'));
    displays.forEach((d, i) => select.append(h('option', { value: String(i) }, d.label)));
    const other = displays.findIndex((d) => !d.primary);
    if (other >= 0) select.value = String(other);

    const overlay = h('div', { class: 'overlay' });
    const close = () => overlay.remove();
    const note = displays.length
      ? 'Use the Full screen button in the new window to fill that monitor.'
      : 'To place windows on a chosen monitor, allow "window management" when your browser asks (Chrome and Edge). Until then, drag the window yourself and use its Full screen button.';
    overlay.append(
      h(
        'div',
        { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Pop out ' + Hub.panelTitles[panel], style: 'width:min(480px,100%)' },
        h('div', { class: 'modal-head' }, h('h2', null, 'Pop out ' + Hub.panelTitles[panel])),
        h('div', { class: 'pane' }, h('div', { class: 'field' }, h('label', { for: 'po-display' }, 'Show on'), select), h('div', { class: 'hint' }, note)),
        h(
          'div',
          { class: 'modal-foot' },
          h('span', { class: 'hint' }, 'Allow pop-ups for this page if asked.'),
          h(
            'div',
            { class: 'dialog-actions' },
            h('button', { class: 'btn small', type: 'button', onclick: close }, 'Cancel'),
            h(
              'button',
              {
                class: 'btn small accent',
                type: 'button',
                onclick: () => {
                  const bounds = displays[Number(select.value)];
                  const r = Hub.windows.popOut(panel, select.value === '' ? undefined : bounds);
                  if (!r.ok) Hub.log('error', r.error);
                  close();
                }
              },
              'Pop out'
            )
          )
        )
      )
    );
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close();
    });
    document.body.append(overlay);
    select.focus();
  }

  // ---------------------------------------------------------------- panel slots (main window)
  function placeholderFor(name) {
    return h(
      'section',
      { class: 'panel placeholder' },
      h('div', { class: 'panel-head' }, h('h2', null, Hub.panelTitles[name])),
      h('p', null, 'Shown in its own window on another monitor.'),
      h('button', { class: 'btn small', type: 'button', onclick: () => Hub.windows.close(name) }, 'Bring it back here')
    );
  }

  function syncPanels() {
    const popped = Hub.windows.list();
    for (const name of Object.keys(slots)) {
      const slot = slots[name];
      const needsAtem = name === 'keys' || name === 'audio';
      const visible = Hub.settings.layout[VISIBILITY_KEY[name]] !== false && !(needsAtem && Hub.isVirtual());
      const isPopped = popped.includes(name);
      slot.el.hidden = !visible;

      if (visible && !isPopped) {
        if (!slot.panel) {
          slot.panel = Hub.panelFactories[name](ctx);
          slot.el.replaceChildren(slot.panel.el);
          slot.panel.update(Hub.currentSnap());
        }
      } else {
        if (slot.panel) {
          slot.panel.destroy();
          slot.panel = null;
        }
        slot.el.replaceChildren(visible && isPopped ? placeholderFor(name) : '');
      }
    }
  }

  // ---------------------------------------------------------------- header + footer (main window)
  function updateChip(snap) {
    if (!chipDot) return;
    Hub.proUpdate(snap);
    if (Hub.isVirtual()) {
      chipDot.className = 'dot ok';
      chipText.textContent = 'Virtual switcher - no ATEM needed';
      return;
    }
    chipDot.className = 'dot ' + (snap.connected ? 'ok' : 'wait');
    chipText.textContent = snap.connected ? (snap.model || 'ATEM') + ' - Connected' : snap.error || !Hub.settings.connection.atemIp ? 'No ATEM found - waiting...' : 'Looking for ATEM...';
  }

  function refreshLayoutSelect() {
    if (!layoutSelect) return;
    layoutSelect.replaceChildren(h('option', { value: '' }, 'Saved layouts...'));
    for (const name of Object.keys(Hub.windows.layouts()).sort()) layoutSelect.append(h('option', { value: name }, name));
    layoutSelect.value = '';
  }

  function paintReadout() {
    if (!readoutEl) return;
    const show = Hub.settings.performance.showReadout;
    readoutEl.hidden = !show;
    if (!show) return;
    // Several windows can report. Prefer this window's own numbers, otherwise a stable pick, so the
    // readout never flips between two reporters.
    const fresh = [...readout.stats.values()].filter((s) => Date.now() - s.t < STATS_FRESH_MS && s.active);
    const st = fresh.find((s) => s.src === hub.pageId) || fresh.sort((x, y) => String(x.src).localeCompare(String(y.src)))[0] || null;
    const parts = [
      ['Hub CPU', readout.cpu === null ? '-' : readout.cpu + '%'],
      ['Hub memory', readout.memoryMb === null ? '-' : readout.memoryMb + ' MB'],
      ['Capture', Hub.isVirtual() ? 'cameras mode' : st && st.info ? st.info : 'off'],
      ['Dropped frames', !Hub.isVirtual() && st ? st.dropped + ' of ' + st.total : '-']
    ];
    const text = JSON.stringify(parts);
    if (text === readout.shown) return; // nothing changed, so don't touch the page (no flicker)
    readout.shown = text;
    readoutEl.replaceChildren(...parts.map(([label, value]) => h('span', null, label + ' ', h('strong', null, value))));
  }

  function restartReadoutTimer() {
    clearInterval(readoutTimer);
    readoutTimer = setInterval(async () => {
      if (document.hidden && Hub.settings.performance.pauseWhenHidden) return;
      try {
        const m = await hub.metrics();
        readout.cpu = m.cpu;
        readout.memoryMb = m.memoryMb;
        paintReadout();
      } catch (e) {
        /* server unreachable: the banner already says so */
      }
    }, Number(Hub.settings.performance.readoutInterval) || 2000);
  }

  // A short checklist that disappears once the ATEM is connected and a capture device is chosen.
  function paintWelcome() {
    if (!welcomeEl) return;
    const virtual = Hub.isVirtual();
    const connected = !!(Hub.snapshot && Hub.snapshot.connected);
    const hasCapture = !!Hub.settings.multiview.captureDeviceId;
    const assigned = Hub.cams.list().some((c) => c.atemInput > 0);
    let dismissed = false;
    try {
      dismissed = localStorage.getItem('stageTrellis.welcomeHidden') === '1';
    } catch (e) {
      /* private mode: just keep showing it */
    }
    const hasCams = Hub.cams.list().length > 0;
    welcomeEl.hidden = dismissed || (virtual ? hasCams && assigned : connected && hasCapture && hasCams);
    if (welcomeEl.hidden) return;

    const step = (number, done, title, text, buttonLabel, tab) =>
      h(
        'div',
        { class: 'step' + (done ? ' done' : '') },
        h('span', { class: 'step-mark', 'aria-hidden': 'true' }, done ? '✓' : String(number)),
        h('div', { class: 'step-text' }, h('strong', null, title + (done ? ' - done' : '')), h('span', { class: 'hint' }, text)),
        done ? null : h('button', { class: 'btn small accent', type: 'button', onclick: () => Hub.openSettings(tab) }, buttonLabel)
      );

    welcomeEl.replaceChildren(
      h(
        'div',
        { class: 'panel-head' },
        h('h2', null, 'Getting started'),
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            onclick: () => {
              try {
                localStorage.setItem('stageTrellis.welcomeHidden', '1');
              } catch (e) {
                /* ignore */
              }
              paintWelcome();
            }
          },
          'Hide this'
        )
      ),
      ...(virtual ? [step(1, hasCams, 'Add your cameras', 'Any webcam, USB camera or network PTZ camera.', 'Add cameras', 'cameras'), step(2, assigned, 'Put cameras in multiview boxes', 'Choose which camera goes in each box. Boxes switch like inputs on a switcher.', 'Assign cameras', 'multiview')] : [
      step(1, connected, 'Connect to your ATEM', 'Enter the ATEM\'s IP address (the factory one is 192.168.10.240). Both must be on the same network.', 'Enter IP address', 'connection'),
      step(2, hasCapture, 'Show the multiview', 'Plug your capture card into the ATEM\'s HDMI out and this computer, then choose it in the list.', 'Choose capture device', 'multiview'),
      step(3, hasCams, 'Add your cameras (optional)', 'Any webcam, USB camera or network PTZ camera. Skip this if you only use the multiview.', 'Add cameras', 'cameras')])
    );
  }

  function buildMain(root) {
    chipDot = h('span', { class: 'dot' });
    chipText = h('span', null, 'ATEM - Connecting...');
    const chip = h('button', { class: 'chip', type: 'button', title: 'Open connection settings', onclick: () => Hub.openSettings(Hub.isVirtual() ? 'multiview' : 'connection') }, chipDot, chipText);

    layoutSelect = h('select', {
      class: 'chip',
      'aria-label': 'Load a saved layout',
      onchange: (e) => {
        if (!e.target.value) return;
        const r = Hub.windows.loadLayout(e.target.value);
        if (!r.ok) Hub.log('error', r.error);
        e.target.value = '';
      }
    });
    refreshLayoutSelect();

    const settingsBtn = h('button', { class: 'btn small', type: 'button', onclick: () => Hub.openSettings() }, 'Settings');
    const quitBtn = Hub.confirmButton('Quit', 'Click again to quit', () => Hub.quit(), 'quit-btn');
    const topbar = h('header', { class: 'topbar' }, h('h1', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'StageTrellis', h('span', { class: 'beta-pill' }, 'BETA')), layoutSelect, Hub.proOnAirPill(), h('div', { class: 'spacer' }), chip, Hub.proLockButton(), Hub.proKeysButton(), settingsBtn, quitBtn);

    for (const name of ['multiview', 'cameras', 'ptz', 'switcher', 'keys', 'audio', 'log']) slots[name] = { el: h('div', null), panel: null };

    const left = h('div', { class: 'col-left' }, slots.multiview.el, slots.switcher.el, slots.keys.el, slots.cameras.el);
    const right = h('div', { class: 'col-right' }, slots.ptz.el, slots.audio.el, slots.log.el);
    readoutEl = h('div', { class: 'statusbar', style: 'padding:0;border:0;background:none' });
    const statusbar = h('footer', { class: 'statusbar' }, readoutEl, h('div', { class: 'spacer' }), h('span', null, 'StageTrellis'));

    welcomeEl = h('section', { class: 'panel welcome', 'aria-label': 'Getting started' });
    root.append(h('div', { class: 'shell' }, topbar, welcomeEl, h('main', { class: 'main-grid' }, left, right), statusbar));
    syncPanels();
    paintReadout();
    paintWelcome();
    restartReadoutTimer();
  }

  function buildPopout(root) {
    const slot = { el: h('div', { class: 'popout' }), panel: null };
    slots[windowKey] = slot;
    if (!Hub.panelFactories[windowKey]) {
      slot.el.append(h('p', null, 'Unknown panel: ' + windowKey));
      root.append(slot.el);
      return;
    }
    document.title = Hub.panelTitles[windowKey] + ' - StageTrellis';
    slot.panel = Hub.panelFactories[windowKey](ctx);
    slot.el.append(slot.panel.el);
    slot.panel.update(Hub.currentSnap());
    root.append(slot.el);
  }

  // ---------------------------------------------------------------- keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (!Hub.settings || !Hub.settings.switcher.keyboardShortcuts) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (document.querySelector('.overlay') || Hub.locked) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const snap = Hub.currentSnap();
    if (!snap || !snap.connected) return;
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (digit) {
      const input = snap.inputs[Number(digit[1]) - 1];
      if (input) {
        Hub.send(e.shiftKey ? 'program' : 'preview', { id: input.id });
        e.preventDefault();
      }
    } else if (e.code === 'Space' && !(t && t.tagName === 'BUTTON')) {
      Hub.send('cut');
      e.preventDefault();
    } else if (e.code === 'Enter' && !(t && t.tagName === 'BUTTON')) {
      Hub.send('auto');
      e.preventDefault();
    }
  });

  // ---------------------------------------------------------------- boot
  function applyBootstrap(b) {
    Hub.settings = b.settings;
    Hub.version = b.version;
    Hub.schema = b.schema;
    Hub.snapshot = b.snapshot;
    Hub.logs = b.logs;
    Hub.cams.set(b.cameras);
    stills = b.stills || stills;
    refreshVirtual();
  }

  function safeLocalStorage() {
    try {
      return window.localStorage;
    } catch (e) {
      return null;
    }
  }

  (async function boot() {
    let channel = null;
    try {
      channel = new BroadcastChannel('stagetrellis-virtual');
    } catch (e) {
      channel = null;
    }
    Hub.virtual = Hub.createVirtualSwitcher({
      fps: () => Number(Hub.settings && Hub.settings.switcher.displayFps) || 30,
      now: () => performance.now(),
      storage: safeLocalStorage(),
      channel,
      log: (level, text) => Hub.log(level, text),
      onChange: () => Hub.settings && onVirtualChange()
    });
    applyBootstrap(await hub.bootstrap());

    banner = h(
      'div',
      { class: 'note', style: 'margin:12px 16px 0;border-color:#ff6b70', role: 'alert', hidden: true },
      'Lost connection to the StageTrellis program. Check that its terminal window is still open. This page reconnects by itself.'
    );
    const root = document.getElementById('app');
    root.append(banner);
    if (isMain) buildMain(root);
    else buildPopout(root);
    updateChip(Hub.currentSnap());
    window.dispatchEvent(new Event('commandhub:ready'));

    hub.onServerStatus(async (up) => {
      banner.hidden = up;
      if (up) {
        try {
          const b = await hub.bootstrap();
          applyBootstrap(b);
          updateChip(Hub.currentSnap());
          forEachPanel((p) => p.update(Hub.currentSnap()));
          forEachPanel((p) => p.settingsChanged(Hub.settings));
        } catch (e) {
          /* the next event will retry */
        }
      }
    });

    let wasConnected = !!(Hub.snapshot && Hub.snapshot.connected);
    hub.onAtemState((snap) => {
      Hub.snapshot = snap;
      if (snap.connected && !wasConnected && pendingPrefs && !Hub.isVirtual()) {
        // A transition style/length was chosen while no ATEM was there. Give it to the ATEM now.
        pendingPrefs = false;
        const pr = Hub.virtual.prefs();
        hub.atem('style', { style: pr.style });
        const frames = Math.min(250, Math.max(1, Math.round((pr.ms * (Number(Hub.settings.switcher.displayFps) || 30)) / 1000)));
        hub.atem('rate', { frames, style: pr.style });
      }
      wasConnected = !!snap.connected;
      if (Hub.isVirtual()) return; // the virtual switcher drives the panels in this mode
      updateChip(snap);
      paintWelcome();
      forEachPanel((p) => p.update(snap));
    });

    hub.onSettings((s) => {
      Hub.settings = s;
      refreshVirtual();
      updateChip(Hub.currentSnap());
      if (isMain) {
        syncPanels();
        paintReadout();
        restartReadoutTimer();
        paintWelcome();
      }
      forEachPanel((p) => p.settingsChanged(s));
      forEachPanel((p) => p.update(Hub.currentSnap()));
      Hub.refreshSettingsUI();
    });

    hub.onStills((value) => {
      Hub.setStills(value);
      refreshVirtual();
    });

    hub.onCameras((list) => {
      Hub.cams.set(list);
      refreshVirtual();
      paintWelcome();
    });

    hub.onLog((entry) => {
      Hub.logs.push(entry);
      if (Hub.logs.length > 200) Hub.logs.shift();
      forEachPanel((p) => p.add && p.add(entry));
    });

    hub.onStats((stats) => {
      if (stats && stats.src) readout.stats.set(stats.src, { ...stats, t: Date.now() });
      paintReadout();
    });

    if (isMain) {
      Hub.windows.onChange(() => syncPanels());
      Hub.windows.onLayouts(() => {
        refreshLayoutSelect();
        Hub.refreshSettingsUI();
      });
    }
  })().catch((err) => {
    document.body.textContent = 'StageTrellis could not start: ' + err.message + '. Is the program still running in its terminal window?';
  });
})();

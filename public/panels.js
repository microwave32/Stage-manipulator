'use strict';
/**
 * UI panels: Switcher, Keys & Macros, Multiview, Activity log.
 *
 * Every panel is created by a factory that receives a `ctx` object and returns
 * { el, update(snapshot), settingsChanged(settings), destroy() }.
 * ctx = { send(name, args), settings(), isPopout, openPopOut(panel), tileClick(id), log(level, msg) }
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});

  // ---------------------------------------------------------------- tiny DOM helper
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = String(v); // CSSOM, so it is allowed by the page's content security policy
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  Hub.h = h;

  const ICON_POPOUT =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';

  function panelHead(title, ctx, panelName, extra) {
    const actions = h('div', { class: 'panel-actions' }, extra);
    if (!ctx.isPopout) {
      const btn = h('button', {
        class: 'icon-btn',
        type: 'button',
        title: 'Pop out ' + title + ' to another monitor',
        'aria-label': 'Pop out ' + title + ' to another monitor',
        onclick: () => ctx.openPopOut(panelName)
      });
      btn.innerHTML = ICON_POPOUT + '<span>Pop out</span>';
      actions.append(btn);
    } else {
      actions.append(
        h(
          'button',
          {
            class: 'icon-btn',
            type: 'button',
            title: 'Toggle full screen on this monitor',
            onclick: () => {
              if (document.fullscreenElement) document.exitFullscreen();
              else document.documentElement.requestFullscreen().catch(() => {});
            }
          },
          'Full screen'
        )
      );
    }
    return h('div', { class: 'panel-head' }, h('h2', null, title), actions);
  }

  Hub.panelHead = panelHead;

  function fpsSetting(ctx) {
    return Number(ctx.settings().switcher.displayFps) || 30;
  }

  // ---------------------------------------------------------------- Switcher
  function createSwitcher(ctx) {
    let last = null;
    let key = '';
    let buses = [];

    const programRow = h('div', { class: 'bus', role: 'group', 'aria-label': 'Program bus' });
    const previewRow = h('div', { class: 'bus', role: 'group', 'aria-label': 'Preview bus' });

    const cutBtn = h('button', { class: 'btn big', type: 'button', onclick: () => ctx.send('cut') }, 'Cut');
    const autoBtn = h('button', { class: 'btn big accent', type: 'button', onclick: () => ctx.send('auto') }, 'Auto');

    const styleBtns = [
      ['Mix', 0],
      ['Dip', 1],
      ['Wipe', 2],
      ['DVE', 3]
    ].map(([label, value]) => {
      const b = h('button', { class: 'btn', type: 'button', onclick: () => ctx.send('style', { style: value }) }, label);
      b.dataset.style = String(value);
      return b;
    });

    // Transition duration in milliseconds, like OBS: type any value or use a quick preset.
    const MAX_MS = 20000;
    const msInput = h('input', { class: 'ms-input', type: 'number', min: 0, max: MAX_MS, step: 50, inputmode: 'numeric', 'aria-label': 'Transition duration in milliseconds' });
    const msNote = h('span', { class: 'hint ms-note', role: 'status' }, '');
    const quick = [250, 500, 1000, 2000].map((ms) => {
      const b = h('button', { class: 'btn small chip', type: 'button', onclick: () => applyMs(ms) }, ms >= 1000 ? ms / 1000 + 's' : ms + 'ms');
      b.dataset.ms = String(ms);
      return b;
    });
    function currentMs() {
      if (last && last.connected && last.me && last.me.rate !== null) return last.me.ms !== undefined ? last.me.ms : Math.round((last.me.rate / fpsSetting(ctx)) * 1000);
      return Hub.virtual.prefs().ms;
    }
    function currentStyle() {
      return last && last.connected && last.me ? last.me.style : Hub.virtual.prefs().style;
    }
    function applyMs(raw) {
      const ms = Math.min(MAX_MS, Math.max(0, Math.round(Number(raw))));
      if (!Number.isFinite(ms)) return paintMs();
      const frames = Math.min(250, Math.max(1, Math.round((ms * fpsSetting(ctx)) / 1000)));
      ctx.send('rate', { ms, frames, style: currentStyle() });
      msInput.value = String(ms);
      const real = !!(last && last.connected && !last.virtual);
      msNote.textContent = real && Math.round((frames / fpsSetting(ctx)) * 1000) !== ms ? 'The ATEM works in whole frames: ' + Math.round((frames / fpsSetting(ctx)) * 1000) + ' ms' : '';
      paintMs();
    }
    function paintMs() {
      const ms = currentMs();
      if (document.activeElement !== msInput) msInput.value = String(ms);
      for (const c of quick) c.classList.toggle('active', Number(c.dataset.ms) === ms);
    }
    msInput.addEventListener('change', () => applyMs(msInput.value));
    msInput.addEventListener('keydown', (e) => e.key === 'Enter' && (applyMs(msInput.value), msInput.blur()));
    const ftbBtn = h('button', { class: 'btn', type: 'button', onclick: () => ctx.send('ftb') }, 'Fade to black');

    const rowEl = h('div', { class: 'row' }, cutBtn, autoBtn);
    const busesEl = h(
      'div',
      { class: 'buses' },
        h('div', { class: 'bus-group' }, h('div', { class: 'label' }, h('span', { class: 'swatch', style: 'background:var(--program)' }), 'Program'), programRow),
        h('div', { class: 'bus-group' }, h('div', { class: 'label' }, h('span', { class: 'swatch', style: 'background:var(--preview)' }), 'Preview'), previewRow)
    );
    const body = h(
      'div',
      { class: 'switcher-body' },
      busesEl,
      h(
        'div',
        { class: 'transition' },
        h('div', { class: 'label' }, 'Transition'),
        rowEl,
        h('div', { class: 'styles' }, styleBtns),
        h('div', { class: 'rate-row' }, h('label', { class: 'hint' }, 'Duration'), msInput, h('span', { class: 'hint' }, 'ms'), h('span', { class: 'spacer' }), ftbBtn),
        h('div', { class: 'rate-row quick' }, ...quick, msNote)
      )
    );
    const noteText = h('span', null, '');
    const note = h('div', { class: 'note waiting', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), noteText, h('button', { class: 'btn small', type: 'button', onclick: () => Hub.openSettings('connection') }, 'Connection settings'));
    const el = h('section', { class: 'panel', 'aria-label': 'Switcher' }, panelHead('Switcher', ctx, 'switcher'), note, body);

    function rebuild(inputs) {
      const sources = inputs.filter((i) => i.id !== Hub.STILL_VIRTUAL && i.id !== Hub.STILL_ATEM).slice(0, 8).map((i) => ({ id: i.id, name: i.shortName, sub: i.longName }));
      sources.push({ id: last && last.virtual ? Hub.STILL_VIRTUAL : Hub.STILL_ATEM, name: 'STILL', sub: Hub.stillLabel(), still: true });
      sources.push({ id: 0, name: 'BLK', sub: 'Black' });
      programRow.replaceChildren();
      previewRow.replaceChildren();
      buses = sources.map((src) => {
        const make = (cmd, verb) =>
          h(
            'button',
            { class: 'bus-btn' + (src.still ? ' still' : ''), type: 'button', 'aria-label': verb + ' ' + src.name, onclick: () => ctx.send(cmd, { id: src.id }) },
            h('span', { class: 'bus-name' }, src.name),
            h('span', { class: 'bus-sub' }, src.sub)
          );
        const prog = make('program', 'Program');
        const prev = make('preview', 'Preview');
        programRow.append(prog);
        previewRow.append(prev);
        return { id: src.id, prog, prev };
      });
    }

    function update(snap) {
      last = snap;
      const ok = !!(snap && snap.connected && snap.me);
      // Without an ATEM only the switching is off. The transition style and length can still be chosen
      // (they are remembered and sent to the ATEM when one connects).
      busesEl.toggleAttribute('inert', !ok);
      rowEl.toggleAttribute('inert', !ok);
      ftbBtn.disabled = !ok;
      note.hidden = ok;
      if (!ok) {
        noteText.textContent = Hub.atemWaitingMessage(snap);
        const pr = Hub.virtual.prefs();
        for (const b of styleBtns) b.classList.toggle('active', Number(b.dataset.style) === pr.style);
        paintMs();
        return;
      }

      const k = JSON.stringify([snap.inputs.map((i) => [i.id, i.shortName, i.longName]), Hub.stillLabel(), !!snap.virtual]);
      if (k !== key) {
        key = k;
        rebuild(snap.inputs);
      }
      for (const b of buses) {
        const isProgram = snap.me.program === b.id;
        const isPreview = snap.me.preview === b.id;
        b.prog.classList.toggle('is-program', isProgram);
        b.prog.setAttribute('aria-pressed', String(isProgram));
        b.prev.classList.toggle('is-preview', isPreview);
        b.prev.setAttribute('aria-pressed', String(isPreview));
      }
      for (const b of styleBtns) b.classList.toggle('active', Number(b.dataset.style) === snap.me.style);
      paintMs();
      ftbBtn.classList.toggle('on-air', snap.me.ftbFullyBlack || snap.me.ftbInTransition);
      autoBtn.classList.toggle('running', !!snap.me.inTransition);
      autoBtn.style.setProperty('--dur', (snap.me.ms !== undefined ? snap.me.ms : Math.round((snap.me.rate / fpsSetting(ctx)) * 1000)) + 'ms');
      ftbBtn.textContent = snap.me.ftbFullyBlack ? 'Black - click to restore' : 'Fade to black';
    }

    return {
      el,
      update,
      settingsChanged() {
        if (last) update(last);
      },
      destroy() {}
    };
  }

  // ---------------------------------------------------------------- Keys & macros
  function createKeys(ctx) {
    let last = null;
    let key = '';
    let dskWidgets = [];

    const keysRow = h('div', { class: 'keys' });
    const macrosRow = h('div', { class: 'macros' });
    const noKeys = h('p', { class: 'hint' }, 'This ATEM reports no downstream keyers.');
    const noMacros = h('p', { class: 'hint' }, 'No macros are recorded on this ATEM yet.');
    const body = h(
      'div',
      { class: 'switcher-body' },
      h('div', { class: 'buses' }, h('div', { class: 'label' }, 'Downstream keys'), keysRow, noKeys),
      h('div', { class: 'transition' }, h('div', { class: 'label' }, 'Macros'), macrosRow, noMacros)
    );
    const el = h('section', { class: 'panel', 'aria-label': 'Keys and macros' }, panelHead('Keys & Macros', ctx, 'keys'), body);

    function rebuild(snap) {
      keysRow.replaceChildren();
      macrosRow.replaceChildren();
      dskWidgets = snap.dsk.map((k, i) => {
        const onAir = h('button', {
          class: 'btn',
          type: 'button',
          onclick: () => {
            const turningOff = !!(last && last.dsk[i] && last.dsk[i].onAir);
            const run = () => ctx.send('dskOnAir', { index: i, onAir: !turningOff });
            if (turningOff && window.confirm('Take downstream key ' + (i + 1) + ' off air?')) run();
            else if (!turningOff) run();
          }
        });
      const auto = h('button', { class: 'btn', type: 'button', 'aria-label': 'Auto transition DSK ' + (i + 1), onclick: () => window.confirm('Run auto transition for downstream key ' + (i + 1) + '?') && ctx.send('dskAuto', { index: i }) }, 'Auto');
        keysRow.append(h('div', { class: 'key' }, onAir, auto));
        return { onAir };
      });
      noKeys.hidden = snap.dsk.length > 0;
      for (const m of snap.macros) {
        macrosRow.append(h('button', { class: 'btn', type: 'button', onclick: () => window.confirm('Run ATEM macro “' + m.name + '”?') && ctx.send('macro', { index: m.index }) }, m.name));
      }
      noMacros.hidden = snap.macros.length > 0;
    }

    function update(snap) {
      last = snap;
      const ok = !!(snap && snap.connected);
      body.toggleAttribute('inert', !ok);
      if (!ok) return;
      const k = JSON.stringify([snap.dsk.length, snap.macros]);
      if (k !== key) {
        key = k;
        rebuild(snap);
      }
      dskWidgets.forEach((w, i) => {
        const on = !!(snap.dsk[i] && snap.dsk[i].onAir);
        w.onAir.textContent = 'DSK ' + (i + 1) + ' - ' + (on ? 'On air' : 'Off');
        w.onAir.classList.toggle('on-air', on);
        w.onAir.setAttribute('aria-pressed', String(on));
      });
    }

    return { el, update, settingsChanged() {}, destroy() {} };
  }

  // ---------------------------------------------------------------- Multiview
  function captureConstraints(s) {
    let [w, hgt] = s.multiview.resolution.split('x').map(Number);
    let fps = Number(s.multiview.frameRate);
    // Presets only ever lower what was chosen. "maximum" leaves it alone.
    if (s.performance.preset === 'balanced') {
      w = Math.min(w, 1920);
      hgt = Math.min(hgt, 1080);
      fps = Math.min(fps, 30);
    } else if (s.performance.preset === 'efficient') {
      w = Math.min(w, 1280);
      hgt = Math.min(hgt, 720);
      fps = Math.min(fps, 30);
    }
    return {
      audio: false,
      video: {
        deviceId: { exact: s.multiview.captureDeviceId },
        width: { ideal: w },
        height: { ideal: hgt },
        frameRate: { ideal: fps }
      }
    };
  }

  function captureKey(s) {
    return [s.multiview.captureDeviceId, s.multiview.resolution, s.multiview.frameRate, s.performance.preset].join('|');
  }

  function createMultiview(ctx) {
    let snap = null;
    let stream = null;
    let token = 0;
    let statsTimer = null;
    let capInfo = '';
    let capKey = '';
    let boxes = [];

    const grid = h('div', { class: 'cmv-grid' });
    const gateText = h('p', { class: 'gate-text' }, '');
    const gateTitle = h('strong', { class: 'gate-title' }, '');
    const gateBtn = h('button', { class: 'btn', type: 'button' }, '');
    const gate = h('div', { class: 'mv-gate', role: 'status' }, h('span', { class: 'gate-icon', 'aria-hidden': 'true' }), gateTitle, gateText, gateBtn);
    const info = h('span', { class: 'hint' }, '');
    const hint = h('p', { class: 'hint' }, 'Each box is cut from the ATEM\'s own multiview picture. Click an input to send it where your settings say.');
    const el = h('section', { class: 'panel', 'aria-label': 'Multiview' }, panelHead('Multiview', ctx, 'multiview', info), gate, grid, hint);

    const isUp = () => !!(snap && snap.connected);

    function showGate(title, text, buttonLabel, onClick) {
      gateTitle.textContent = title;
      gateText.textContent = text;
      gateBtn.textContent = buttonLabel || '';
      gateBtn.hidden = !buttonLabel;
      gateBtn.onclick = onClick || null;
      gate.hidden = false;
      grid.hidden = true;
      hint.hidden = true;
    }

    // Where each window sits inside the ATEM's multiview picture (the standard Mini Pro layout).
    function regionFor(kind, index, programRight) {
      if (kind === 'pgm') return { x: programRight ? 0.5 : 0, y: 0, w: 0.5, h: 0.5 };
      if (kind === 'pvw') return { x: programRight ? 0 : 0.5, y: 0, w: 0.5, h: 0.5 };
      return { x: index * 0.25, y: 0.5, w: 0.25, h: 0.5 };
    }

    function makeBox(title, region, o) {
      const video = h('video', { class: 'cmv-crop', muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true' });
      video.muted = true;
      const cs = video.style;
      cs.width = 100 / region.w + '%';
      cs.height = 100 / region.h + '%';
      cs.left = (-region.x / region.w) * 100 + '%';
      cs.top = (-region.y / region.h) * 100 + '%';
      const tag = h('span', { class: 'cmv-tag' }, title);
      const hit = o.onClick ? h('button', { class: 'cam-hit', type: 'button', onclick: o.onClick, 'aria-label': o.aria }) : null;
      const box = h('div', { class: 'cmv-box ' + (o.cls || '') }, video, hit, tag);
      box.style.gridColumn = 'span ' + o.span;
      return { el: box, video };
    }

    function build() {
      const s = ctx.settings();
      const right = s.multiview.programSide === 'right';
      const inputs = snap && snap.inputs && snap.inputs.length ? snap.inputs.slice(0, 4) : [1, 2, 3, 4].map((id) => ({ id, shortName: 'IN ' + id }));
      const verb = s.switcher.tileClickAction === 'program' ? (s.switcher.transitionOnProgram === false ? 'Cut to' : 'Switch to') : 'Preview';
      grid.style.gridTemplateColumns = 'repeat(4, minmax(0, 1fr))';
      grid.replaceChildren();
      const pgm = makeBox('PROGRAM', regionFor('pgm', 0, right), { span: 2, cls: 'big' });
      const pvw = makeBox('PREVIEW', regionFor('pvw', 0, right), { span: 2, cls: 'big' });
      pgm.kind = 'pgm';
      pvw.kind = 'pvw';
      grid.append(...(right ? [pvw.el, pgm.el] : [pgm.el, pvw.el]));
      boxes = [pgm, pvw];
      inputs.forEach((inp, i) => {
        const b = makeBox(String(inp.id), regionFor('in', i), {
          span: 1,
          onClick: () => ctx.tileClick(inp.id),
          aria: verb + ' ' + (inp.longName || inp.shortName)
        });
        b.id = inp.id;
        boxes.push(b);
        grid.append(b.el);
      });
      grid.classList.toggle('no-tally', !s.multiview.showTally);
      attachStream();
      paintTally();
    }

    function attachStream() {
      for (const b of boxes) {
        if (b.video.srcObject !== stream) {
          b.video.srcObject = stream;
          if (stream) b.video.play().catch(() => {});
        }
      }
    }

    function paintTally() {
      const me = snap && snap.me;
      for (const b of boxes) {
        if (b.kind === 'pgm') b.el.classList.add('pgm');
        else if (b.kind === 'pvw') b.el.classList.add('pvw');
        else {
          b.el.classList.toggle('pgm', !!(me && me.program === b.id));
          b.el.classList.toggle('pvw', !!(me && me.preview === b.id));
        }
      }
    }

    function stopCapture() {
      token += 1;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      boxes.forEach((b) => (b.video.srcObject = null));
      capInfo = '';
      info.textContent = '';
    }

    // The capture device is only opened while an ATEM is connected, so nothing (not even a webcam) is
    // ever shown as a multiview without one.
    async function startCapture() {
      stopCapture();
      const s = ctx.settings();
      capKey = captureKey(s);
      if (!isUp()) return;
      if (!s.multiview.captureDeviceId) {
        showGate('Choose your capture device', 'The ATEM is connected. Pick the capture card that is plugged into its HDMI out.', 'Open multiview settings', () => Hub.openSettings('multiview'));
        return;
      }
      const mine = token;
      try {
        const st = await navigator.mediaDevices.getUserMedia(captureConstraints(s));
        if (mine !== token || !isUp()) {
          st.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = st;
        attachStream();
        const ts = st.getVideoTracks()[0].getSettings();
        capInfo = ts.width + 'x' + ts.height + ' @ ' + Math.round(ts.frameRate || 0) + ' fps';
        info.textContent = 'Capture: ' + capInfo;
        gate.hidden = true;
        grid.hidden = false;
        hint.hidden = false;
      } catch (err) {
        if (mine !== token) return;
        showGate('Could not open the capture device', 'It may be unplugged or in use by another app.', 'Open multiview settings', () => Hub.openSettings('multiview'));
        ctx.log('error', 'Capture failed: ' + (err && err.message ? err.message : err));
      }
    }

    // Shows the right thing for the current connection state.
    function reconcile() {
      if (!isUp()) {
        stopCapture();
        showGate('No ATEM connected', 'There is no multiview to show. It appears here by itself as soon as an ATEM is connected.', 'Connection settings', () => Hub.openSettings('connection'));
        return;
      }
      if (!stream) startCapture();
    }

    function report() {
      let dropped = 0;
      let total = 0;
      const v = boxes[0] && boxes[0].video;
      if (stream && v && v.getVideoPlaybackQuality) {
        const q = v.getVideoPlaybackQuality();
        dropped = q.droppedVideoFrames;
        total = q.totalVideoFrames;
      }
      window.hub.reportStats({ dropped, total, info: capInfo, active: !!stream });
    }

    function startStats() {
      clearInterval(statsTimer);
      statsTimer = setInterval(report, Number(ctx.settings().performance.readoutInterval) || 2000);
    }

    function onVisibility() {
      if (document.hidden) {
        if (ctx.settings().performance.pauseWhenHidden) stopCapture();
      } else if (!stream && isUp()) {
        startCapture();
      }
    }
    document.addEventListener('visibilitychange', onVisibility);

    build();
    reconcile();
    startStats();

    return {
      el,
      update(s) {
        const wasUp = isUp();
        const before = snap && snap.inputs ? JSON.stringify(snap.inputs.slice(0, 4).map((i) => i.id)) : '';
        snap = s;
        const after = snap && snap.inputs ? JSON.stringify(snap.inputs.slice(0, 4).map((i) => i.id)) : '';
        if (before !== after) build();
        else paintTally();
        if (wasUp !== isUp()) reconcile();
      },
      settingsChanged(s) {
        build();
        if (captureKey(s) !== capKey) {
          stopCapture();
          reconcile();
        }
        startStats();
      },
      destroy() {
        stopCapture();
        clearInterval(statsTimer);
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }

  // Multiview built from the cameras themselves: Program + Preview on top, then one box per input.
  // The Program window plays the virtual switcher's transitions (mix, dip, wipe, push) for real.
  function createCameraMultiview(ctx) {
    let snap = null;
    let boxes = [];
    let pgmBox = null;
    let pvwBox = null;
    let layers = [];
    let base = 0; // which of the two Program layers is currently "on air"
    let raf = 0;
    const grid = h('div', { class: 'cmv-grid' });
    const hint = h('p', { class: 'hint' }, 'Each box shows the camera assigned to that input. Click a box to switch to it. Assign cameras in Settings > Multiview.');
    const el = h('section', { class: 'panel', 'aria-label': 'Multiview' }, panelHead('Multiview', ctx, 'multiview'), grid, hint);

    const camFor = (id) => (id ? Hub.cams.list().find((c) => c.atemInput === id) || null : null);
    // What input N shows: a camera, or (for the STILL button) the picture chosen in Settings > Stills.
    function srcFor(id) {
      if (id === Hub.STILL_VIRTUAL) {
        const s = Hub.activeStill();
        return s ? { key: 'still|' + s.id, still: s.url, name: s.name } : null;
      }
      const c = camFor(id);
      return c ? { key: c.id + '|' + c.deviceId, cam: c, name: c.name } : null;
    }

    function makeLayer() {
      const video = h('video', { class: 'cam-video', muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true' });
      video.muted = true;
      const msg = h('div', { class: 'cam-msg' });
      const img = h('img', { class: 'cmv-still', alt: '', hidden: true });
      return { el: h('div', { class: 'cmv-layer' }, video, img, msg), video, img, msg, camId: null, lease: null, set: false };
    }

    function setLayer(l, src, emptyText) {
      const id = src ? src.key : '';
      if (l.set && l.camId === id) {
        if (!src) l.msg.textContent = emptyText;
        return;
      }
      l.set = true;
      l.camId = id;
      if (l.lease) l.lease.release();
      l.lease = null;
      l.img.hidden = !(src && src.still);
      l.video.hidden = !!(src && src.still);
      if (src && src.still) {
        l.video.srcObject = null;
        l.img.src = src.still;
        l.msg.hidden = true;
        return;
      }
      if (!src) {
        l.msg.textContent = emptyText;
        l.msg.hidden = false;
        l.video.srcObject = null;
        return;
      }
      l.msg.hidden = true;
      l.lease = Hub.attachCamera(l.video, src.cam, (t) => {
        l.msg.textContent = t;
        l.msg.hidden = !t;
      });
    }

    function makeBox(title, o) {
      const layer = makeLayer();
      const tag = h('span', { class: 'cmv-tag' }, title);
      const name = h('span', { class: 'cam-label' });
      const hit = o.onClick ? h('button', { class: 'cam-hit', type: 'button', onclick: o.onClick, 'aria-label': o.aria }) : null;
      const box = h('div', { class: 'cmv-box ' + (o.cls || '') }, layer.el, hit, tag, name);
      if (o.span) box.style.gridColumn = 'span ' + o.span;
      return { el: box, layer, name };
    }

    function build() {
      stopLoop();
      allLayers().forEach((l) => l.lease && l.lease.release());
      boxes = [];
      const n = Math.max(1, Math.min(8, Number(ctx.settings().multiview.boxCount) || 4));
      const cols = n <= 2 ? 2 : n === 3 ? 6 : 4;
      const span = n <= 4 ? cols / n : 1;
      grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
      grid.replaceChildren();
      pgmBox = makeBox('PROGRAM', { span: cols / 2, cls: 'big' });
      pvwBox = makeBox('PREVIEW', { span: cols / 2, cls: 'big' });
      // Program is drawn from two stacked layers so one can be faded or slid over the other.
      const second = makeLayer();
      layers = [pgmBox.layer, second];
      pgmBox.el.insertBefore(second.el, pgmBox.layer.el.nextSibling);
      pgmBox.dip = h('div', { class: 'cmv-dip' });
      pgmBox.blk = h('div', { class: 'cmv-dip' });
      pgmBox.el.insertBefore(pgmBox.dip, second.el.nextSibling);
      pgmBox.el.insertBefore(pgmBox.blk, pgmBox.dip.nextSibling);
      base = 0;
      const side = ctx.settings().multiview.programSide;
      grid.append(...(side === 'right' ? [pvwBox.el, pgmBox.el] : [pgmBox.el, pvwBox.el]));
      for (let i = 1; i <= n; i++) {
        const b = makeBox(String(i), { span, onClick: () => ctx.tileClick(i), aria: 'Switch to input ' + i });
        b.id = i;
        boxes.push(b);
        grid.append(b.el);
      }
      paint();
    }

    function allLayers() {
      return boxes.map((b) => b.layer).concat(layers, [pvwBox && pvwBox.layer]).filter(Boolean);
    }

    function reset(l) {
      const s = l.el.style;
      s.opacity = '';
      s.transform = '';
      s.clipPath = '';
      s.zIndex = '';
      s.visibility = '';
    }

    // Draw one frame of the transition (or the idle state).
    function drawProgram() {
      const t = snap && snap.virtual ? Hub.virtual.transition() : null;
      const a = layers[base];
      const b = layers[1 - base];
      layers.forEach(reset);
      pgmBox.dip.style.opacity = '0';
      if (!t) {
        b.el.style.opacity = '0'; // loaded and ready, but not on air
        b.el.style.zIndex = '0';
        a.el.style.zIndex = '1';
      } else {
        const p = t.p;
        a.el.style.zIndex = '1';
        b.el.style.zIndex = '2';
        if (t.style === 0) b.el.style.opacity = String(p);
        else if (t.style === 1) {
          // dip to black: the old picture fades out, then the new one fades in
          b.el.style.opacity = p < 0.5 ? '0' : '1';
          a.el.style.opacity = p < 0.5 ? '1' : '0';
          pgmBox.dip.style.opacity = String(p < 0.5 ? p * 2 : (1 - p) * 2);
        } else if (t.style === 2) b.el.style.clipPath = 'inset(0 ' + (1 - p) * 100 + '% 0 0)';
        else {
          a.el.style.transform = 'translateX(' + -p * 100 + '%)';
          b.el.style.transform = 'translateX(' + (1 - p) * 100 + '%)';
        }
      }
      pgmBox.blk.style.opacity = String(snap && snap.virtual ? Hub.virtual.fadeToBlack() : 0);
    }

    function loop() {
      drawProgram();
      raf = Hub.virtual.animating() ? requestAnimationFrame(loop) : 0;
    }
    function stopLoop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    function paint() {
      if (!pgmBox) return;
      const ok = !!(snap && snap.connected && snap.me);
      const tally = !!ctx.settings().multiview.showTally;
      const pId = ok ? snap.me.program : 0;
      const vId = ok ? snap.me.preview : 0;
      const t = ok && snap.me.inTransition ? Hub.virtual.transition() : null;
      const empty = (id, what) => (id === Hub.STILL_VIRTUAL ? 'No still uploaded. Add one in Settings > Stills' : id ? 'No camera assigned to input ' + id : what + ' is black');

      // Keep the on-air layer showing "from"/program and the other layer ready with "to"/preview.
      const wantBase = t ? t.from : pId;
      const wantOther = t ? t.to : vId;
      const idOf = (l) => l.camId;
      const keyOf = (id) => {
        const s = srcFor(id);
        return s ? s.key : '';
      };
      if (layers[1 - base].set && idOf(layers[1 - base]) === keyOf(wantBase) && idOf(layers[base]) !== keyOf(wantBase)) base = 1 - base;
      setLayer(layers[base], srcFor(wantBase), empty(wantBase, 'Program'));
      setLayer(layers[1 - base], srcFor(wantOther), empty(wantOther, 'Preview'));
      setLayer(pvwBox.layer, srcFor(vId), empty(vId, 'Preview'));
      const pc = srcFor(pId);
      const vc = srcFor(vId);
      const labels = ctx.settings().video.showLabels;
      pgmBox.name.textContent = labels && pc ? pc.name : '';
      pvwBox.name.textContent = labels && vc ? vc.name : '';
      pgmBox.el.classList.toggle('pgm', tally && ok);
      pvwBox.el.classList.toggle('pvw', tally && ok);
      for (const b of boxes) {
        const c = srcFor(b.id);
        setLayer(b.layer, c, 'No camera assigned');
        b.name.textContent = labels && c ? c.name : '';
        b.el.classList.toggle('pgm', tally && ok && pId === b.id);
        b.el.classList.toggle('pvw', tally && ok && vId === b.id && pId !== b.id);
      }
      drawProgram();
      if (!raf && ok && Hub.virtual.animating()) raf = requestAnimationFrame(loop);
    }

    const redo = () => {
      allLayers().forEach((l) => (l.set = false));
      paint();
    };
    const off = Hub.cams.onList(redo);
    const offStills = Hub.onStills(redo);
    build();

    return {
      el,
      update(s) {
        snap = s;
        paint();
      },
      settingsChanged() {
        build();
      },
      destroy() {
        off();
        offStills();
        stopLoop();
        allLayers().forEach((l) => l.lease && l.lease.release());
      }
    };
  }

  // One panel that can be either kind, so switching the mode in Settings takes effect straight away.
  function createMultiviewPanel(ctx) {
    const modeOf = () => ctx.settings().multiview.mode || 'capture';
    const make = () => (modeOf() === 'cameras' ? createCameraMultiview(ctx) : createMultiview(ctx));
    const host = h('div', { class: 'mv-host' });
    let mode = modeOf();
    let inner = make();
    let snap = null;
    host.append(inner.el);
    return {
      el: host,
      update(s) {
        snap = s;
        inner.update(s);
      },
      settingsChanged(s) {
        if (modeOf() !== mode) {
          inner.destroy();
          mode = modeOf();
          inner = make();
          host.replaceChildren(inner.el);
          if (snap) inner.update(snap);
        } else inner.settingsChanged(s);
      },
      destroy() {
        inner.destroy();
      }
    };
  }

  // ---------------------------------------------------------------- Audio
  const DB_MIN = -60;
  const DB_MAX = 6;
  const DB_MARKS = [-60, -40, -20, -10, 0, 6];

  function dbText(db) {
    return (db > 0 ? '+' : '') + db.toFixed(1) + ' dB';
  }

  function createAudio(ctx) {
    let last = null;
    let key = '';
    let widgets = [];

    const list = h('div', { class: 'audio-list' });
    const empty = h('p', { class: 'hint' }, 'No audio channels reported yet.');
    const note = h('div', { class: 'note' }, 'Not connected to the ATEM.');
    const hint = h('p', { class: 'hint' }, 'Double-click a fader to return it to 0 dB. Levels are the ATEM mixer gain for each input.');
    const el = h('section', { class: 'panel', 'aria-label': 'Audio' }, panelHead('Audio', ctx, 'audio'), note, list, empty, hint);

    function rebuild(channels) {
      list.replaceChildren();
      widgets = channels.map((c) => {
        const label = h('span', { class: 'ch-db' }, '');
        const slider = h('input', {
          class: 'fader',
          type: 'range',
          min: DB_MIN,
          max: DB_MAX,
          step: 0.5,
          'aria-label': c.name + ' level'
        });
        let dragging = false;
        let sendTimer = null;
        const push = () => ctx.send('audioGain', { id: c.id, gain: Number(slider.value) });
        slider.addEventListener('pointerdown', () => (dragging = true));
        slider.addEventListener('input', () => {
          label.textContent = dbText(Number(slider.value));
          if (!sendTimer) {
            sendTimer = setTimeout(() => {
              sendTimer = null;
              push();
            }, 60);
          }
        });
        slider.addEventListener('change', () => {
          clearTimeout(sendTimer);
          sendTimer = null;
          push();
          dragging = false;
        });
        slider.addEventListener('dblclick', () => {
          slider.value = 0;
          label.textContent = dbText(0);
          push();
        });
        const mute = h('button', { class: 'btn small', type: 'button' }, 'Mute');
        mute.addEventListener('click', () => {
          const entry = last && last.audio.find((x) => x.id === c.id);
          const isOn = entry ? entry.mixOption !== 0 : true;
          ctx.send('audioMix', { id: c.id, mixOption: isOn ? 0 : 1 });
        });

        const scale = h('div', { class: 'ch-scale', 'aria-hidden': 'true' });
        for (const m of DB_MARKS) {
          const s = h('span', { style: 'left:' + ((m - DB_MIN) / (DB_MAX - DB_MIN)) * 100 + '%' }, m > 0 ? '+' + m : String(m));
          scale.append(s);
        }
        list.append(h('div', { class: 'ch' }, h('span', { class: 'ch-name', title: c.name }, c.name), h('div', { class: 'ch-rail' }, slider, scale), label, mute));
        return { id: c.id, slider, label, mute, isDragging: () => dragging };
      });
    }

    function update(snap) {
      last = snap;
      const ok = !!(snap && snap.connected);
      note.hidden = ok;
      list.toggleAttribute('inert', !ok);
      const channels = ok ? snap.audio || [] : [];
      empty.hidden = !ok || channels.length > 0;
      if (!ok) return;

      const k = JSON.stringify(channels.map((c) => [c.id, c.name]));
      if (k !== key) {
        key = k;
        rebuild(channels);
      }
      for (const w of widgets) {
        const c = channels.find((x) => x.id === w.id);
        if (!c) continue;
        const muted = c.mixOption === 0;
        if (!w.isDragging()) {
          w.slider.value = Math.min(DB_MAX, Math.max(DB_MIN, c.gain));
          w.label.textContent = dbText(Number(w.slider.value));
        }
        w.slider.classList.toggle('muted', muted);
        w.mute.classList.toggle('on-air', muted);
        w.mute.textContent = muted ? 'Muted' : c.mixOption === 2 ? 'AFV' : 'Mute';
        w.mute.setAttribute('aria-pressed', String(muted));
      }
    }

    return { el, update, settingsChanged() {}, destroy() {} };
  }

  // ---------------------------------------------------------------- Activity log
  function createLog(ctx) {
    const list = h('ul', { class: 'log-list', 'aria-live': 'polite' });
    const status = h('span', { class: 'hint', role: 'status' }, '');
    const copyBtn = h('button', { class: 'btn small', type: 'button', onclick: copyAll }, 'Copy log');
    const el = h('section', { class: 'panel', 'aria-label': 'Activity log' }, panelHead('Activity log', ctx, 'log', [status, copyBtn]), list);

    async function copyAll() {
      const text = (Hub.logs || []).map((e) => new Date(e.time).toLocaleString() + '  [' + e.level + ']  ' + e.message).join('\n');
      let done = false;
      try {
        await navigator.clipboard.writeText(text);
        done = true;
      } catch (e) {
        const ta = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;left:-9999px;top:0' });
        ta.value = text;
        document.body.append(ta);
        ta.select();
        try {
          done = document.execCommand('copy');
        } catch (err) {
          done = false;
        }
        ta.remove();
      }
      status.textContent = done ? 'Copied ' + (Hub.logs || []).length + ' lines' : 'Copy was blocked. Select the text and press Ctrl+C instead.';
      setTimeout(() => (status.textContent = ''), 3000);
    }

    function add(entry) {
      const time = new Date(entry.time).toLocaleTimeString();
      list.append(h('li', { class: entry.level }, h('span', { class: 't' }, time), entry.message));
      while (list.children.length > 200) list.firstChild.remove();
      list.scrollTop = list.scrollHeight;
    }
    (Hub.logs || []).forEach(add);

    return { el, update() {}, settingsChanged() {}, add, destroy() {} };
  }

  Hub.panelFactories = {
    multiview: createMultiviewPanel,
    switcher: createSwitcher,
    keys: createKeys,
    audio: createAudio,
    log: createLog
  };
  Hub.panelTitles = { multiview: 'Multiview', switcher: 'Switcher', keys: 'Keys & Macros', audio: 'Audio', log: 'Activity log' };
})();

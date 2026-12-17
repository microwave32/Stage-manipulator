'use strict';
/** Two panels: the camera wall (every camera at a glance) and Camera control (joystick, zoom, presets). */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;

  /** Shows a camera in a <video>. Returns { release } and reports problems through onError. */
  function attach(video, cam, onError) {
    let lease = null;
    let gone = false;
    if (!cam.deviceId) {
      onError('No video source chosen. Open Settings, then Cameras.');
      return { release() {} };
    }
    const opts = { ...Hub.cameraStreamOptions(), ptz: cam.ptz && cam.ptz.type === 'uvc' };
    Hub.streams
      .acquire(cam.deviceId, opts)
      .then((l) => {
        if (gone) return l.release();
        lease = l;
        video.srcObject = l.stream;
        video.play().catch(() => {});
        onError('');
      })
      .catch((err) => {
        if (gone) return;
        const busy = err.name === 'NotReadableError';
        onError(busy ? 'Camera is in use by another program' : err.name === 'NotFoundError' || err.name === 'OverconstrainedError' ? 'Camera not found. Is it plugged in?' : 'Camera could not start: ' + err.message);
      });
    return {
      release() {
        gone = true;
        video.srcObject = null;
        if (lease) lease.release();
      }
    };
  }

  Hub.attachCamera = attach;

  function videoEl() {
    const v = h('video', { class: 'cam-video', muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true' });
    v.muted = true;
    return v;
  }

  function tallyOf(cam, snap) {
    if (!cam.atemInput || !snap || !snap.connected || !snap.me) return '';
    if (snap.me.program === cam.atemInput) return 'pgm';
    if (snap.me.preview === cam.atemInput) return 'pvw';
    return '';
  }

  // ------------------------------------------------------------------ camera wall
  function createCameras(ctx) {
    const grid = h('div', { class: 'cam-grid' });
    const el = h('section', { class: 'panel', 'aria-label': 'Cameras' }, Hub.panelHead('Cameras', ctx, 'cameras'), grid);
    let tiles = [];
    let lastSnap = null;

    function build() {
      tiles.forEach((t) => t.lease.release());
      tiles = [];
      const list = Hub.cams.list();
      if (!list.length) {
        grid.replaceChildren(
          h(
            'div',
            { class: 'empty' },
            h('strong', null, 'No cameras yet'),
            h('span', { class: 'hint' }, 'Add webcams, USB cameras or network PTZ cameras to see them here and control them.'),
            h('button', { class: 'btn small accent', type: 'button', onclick: () => Hub.openSettings('cameras') }, 'Add cameras')
          )
        );
        return;
      }
      grid.replaceChildren();
      for (const cam of list) {
        const video = videoEl();
        const msg = h('div', { class: 'cam-msg' });
        const hit = h('button', { class: 'cam-hit', type: 'button', 'aria-label': 'Control ' + cam.name, onclick: () => Hub.cams.select(cam.id) });
        const badge = Hub.ptz.canControl(cam) ? h('span', { class: 'cam-badge' }, 'PTZ') : null;
        const label = h('span', { class: 'cam-label' }, cam.name);
        const links = cam.atemInput
          ? h(
              'div',
              { class: 'cam-links' },
              h('button', { class: 'btn small', type: 'button', onclick: () => ctx.send('preview', { id: cam.atemInput }) }, 'Preview'),
              h('button', { class: 'btn small', type: 'button', onclick: () => ctx.send('program', { id: cam.atemInput }) }, 'Program')
            )
          : null;
        const frame = h('div', { class: 'cam-frame' }, video, msg, hit, Hub.settings.video.showLabels ? label : null, badge);
        const tile = h('div', { class: 'cam-tile' }, frame, links);
        grid.append(tile);
        const lease = attach(video, cam, (text) => {
          msg.textContent = text;
          msg.hidden = !text;
        });
        tiles.push({ cam, tile, frame, lease });
      }
      paintSelection();
      paintTally();
    }

    function paintSelection() {
      const id = Hub.cams.selectedId();
      tiles.forEach((t) => t.frame.classList.toggle('selected', t.cam.id === id));
    }

    function paintTally() {
      tiles.forEach((t) => {
        const state = tallyOf(t.cam, lastSnap);
        t.frame.classList.toggle('pgm', state === 'pgm');
        t.frame.classList.toggle('pvw', state === 'pvw');
      });
    }

    const offs = [Hub.cams.onList(build), Hub.cams.onSelect(paintSelection)];
    build();

    return {
      el,
      update(snap) {
        lastSnap = snap;
        paintTally();
      },
      settingsChanged() {
        build();
      },
      destroy() {
        offs.forEach((f) => f());
        tiles.forEach((t) => t.lease.release());
        tiles = [];
      }
    };
  }

  // ------------------------------------------------------------------ camera control
  function createPtz(ctx) {
    const tabs = h('div', { class: 'cam-tabs', role: 'tablist', 'aria-label': 'Choose a camera' });
    const video = videoEl();
    const msg = h('div', { class: 'cam-msg' });
    const frame = h('div', { class: 'cam-frame ptz-view' }, video, msg);
    const note = h('div', { class: 'note', hidden: true });
    const speedOut = h('output', { class: 'range-val' });
    const speed = h('input', { type: 'range', class: 'slider', min: 1, max: 10, step: 1, 'aria-label': 'Movement speed' });
    const presetBox = h('div', { class: 'presets' });
    const editBtn = h('button', { class: 'btn small', type: 'button', 'aria-pressed': 'false' }, 'Edit presets');
    let editing = false;
    let lease = null;
    let current = null;
    let sendTimer = null;
    let lastSend = 0;
    let pending = null;

    const cfg = () => Hub.settings.ptz;
    const scale = () => (Number(cfg().speed) || 5) / 10;

    function sendMove(x, y) {
      const cam = current;
      if (!cam || !Hub.ptz.canControl(cam)) return;
      const tilt = cfg().invertTilt ? -y : y;
      Hub.ptz.move(cam, x * scale(), tilt * scale());
    }

    const joystick = Hub.createJoystick({
      config: cfg,
      onChange(x, y) {
        pending = { x, y };
        if (x === 0 && y === 0) {
          clearTimeout(sendTimer);
          sendTimer = null;
          pending = null;
          if (current && Hub.ptz.canControl(current)) Hub.ptz.stop(current);
          return;
        }
        const wait = 100 - (Date.now() - lastSend);
        if (wait <= 0) flush();
        else if (!sendTimer) sendTimer = setTimeout(flush, wait);
      }
    });

    function flush() {
      sendTimer = null;
      if (!pending) return;
      lastSend = Date.now();
      sendMove(pending.x, pending.y);
      pending = null;
    }

    function holdButton(label, dir, aria) {
      const b = h('button', { class: 'btn zoom-btn', type: 'button', 'aria-label': aria }, label);
      const stop = () => {
        if (b.dataset.on && current) Hub.ptz.zoom(current, 0);
        delete b.dataset.on;
      };
      b.addEventListener('pointerdown', (e) => {
        if (!current || !Hub.ptz.canControl(current)) return;
        b.dataset.on = '1';
        b.setPointerCapture(e.pointerId);
        Hub.ptz.zoom(current, dir * Math.max(0.2, scale()));
      });
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
      b.addEventListener('lostpointercapture', stop);
      b.addEventListener('keydown', (e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && current && Hub.ptz.canControl(current)) {
          b.dataset.on = '1';
          Hub.ptz.zoom(current, dir * Math.max(0.2, scale()));
          e.preventDefault();
        }
      });
      b.addEventListener('keyup', stop);
      b.addEventListener('blur', stop);
      return b;
    }

    const zoomIn = holdButton('Zoom in +', 1, 'Zoom in (hold)');
    const zoomOut = holdButton('Zoom out -', -1, 'Zoom out (hold)');
    const homeBtn = h('button', { class: 'btn', type: 'button', onclick: () => current && Hub.ptz.home(current) }, 'Home');

    function paintSpeed() {
      const v = Number(cfg().speed) || 5;
      speed.value = v;
      speed.style.setProperty('--pct', ((v - 1) / 9) * 100 + '%');
      speedOut.textContent = String(v);
    }
    speed.addEventListener('input', () => {
      speed.style.setProperty('--pct', ((speed.value - 1) / 9) * 100 + '%');
      speedOut.textContent = speed.value;
    });
    speed.addEventListener('change', () => window.hub.setSetting('ptz', 'speed', Number(speed.value)));

    editBtn.addEventListener('click', () => {
      editing = !editing;
      editBtn.setAttribute('aria-pressed', String(editing));
      editBtn.classList.toggle('active', editing);
      editBtn.textContent = editing ? 'Done' : 'Edit presets';
      paintPresets();
    });

    function paintPresets() {
      presetBox.replaceChildren();
      const cam = current;
      if (!cam) return;
      const can = Hub.ptz.canControl(cam);
      const list = Hub.cams.presets(cam.id);
      list.forEach((p, i) => {
        if (!editing) {
          presetBox.append(
            h(
              'button',
              {
                class: 'btn preset' + (p.name || p.data ? ' filled' : ''),
                type: 'button',
                disabled: !can,
                title: p.name ? 'Go to ' + p.name : 'Go to preset ' + (i + 1),
                onclick: () => Hub.ptz.recall(cam, i, p.data)
              },
              h('span', { class: 'preset-n' }, String(i + 1)),
              h('span', { class: 'preset-name' }, p.name || 'Empty')
            )
          );
          return;
        }
        const name = h('input', { type: 'text', maxlength: '24', value: p.name, placeholder: 'Preset ' + (i + 1), 'aria-label': 'Name for preset ' + (i + 1) });
        name.addEventListener('change', () => Hub.cams.setPreset(cam.id, i, { name: name.value.trim() }));
        presetBox.append(
          h(
            'div',
            { class: 'preset-edit' },
            h('span', { class: 'preset-n' }, String(i + 1)),
            name,
            h(
              'button',
              {
                class: 'btn small accent',
                type: 'button',
                disabled: !can,
                onclick: async () => {
                  const data = await Hub.ptz.save(cam, i);
                  if (!data) return;
                  Hub.cams.setPreset(cam.id, i, { data, name: name.value.trim() || 'Preset ' + (i + 1) });
                  Hub.log('info', cam.name + ': saved preset ' + (i + 1));
                  paintPresets();
                }
              },
              'Save position'
            )
          )
        );
      });
    }

    function paintTabs() {
      const list = Hub.cams.list();
      const sel = Hub.cams.selectedId();
      tabs.replaceChildren(
        ...list.map((c) =>
          h('button', { class: 'tab' + (c.id === sel ? ' active' : ''), type: 'button', role: 'tab', 'aria-selected': String(c.id === sel), onclick: () => Hub.cams.select(c.id) }, c.name)
        )
      );
    }

    function show() {
      joystick.release();
      if (lease) lease.release();
      lease = null;
      const cam = Hub.cams.selected();
      if (current && current !== cam && Hub.ptz.canControl(current)) Hub.ptz.stop(current);
      current = cam;
      paintTabs();
      paintSpeed();
      const can = !!cam && Hub.ptz.canControl(cam);
      joystick.setDisabled(!can);
      [zoomIn, zoomOut, homeBtn, speed].forEach((b) => (b.disabled = !can));
      editBtn.disabled = !cam;
      frame.hidden = !cam;
      note.hidden = false;
      if (!cam) {
        note.textContent = 'Add a camera in Settings, then Cameras, to control it here.';
      } else if (!can) {
        note.textContent = cam.name + ' has no motor control set up, so the joystick is off. You can choose USB or network control in Settings, then Cameras.';
      } else {
        note.textContent = cam.name + ': ' + Hub.ptz.describe(cam) + '. Drag the knob to move; push gently for slow, precise movement.';
      }
      if (cam) lease = attach(video, cam, (t) => ((msg.textContent = t), (msg.hidden = !t)));
      paintPresets();
    }

    const offs = [Hub.cams.onList(show), Hub.cams.onSelect(show)];
    const body = h(
      'div',
      { class: 'ptz-body' },
      h('div', { class: 'ptz-left' }, frame),
      h(
        'div',
        { class: 'ptz-right' },
        joystick.el,
        h('div', { class: 'zoom-row' }, zoomOut, zoomIn),
        h('div', { class: 'speed-row' }, h('span', { class: 'label' }, 'Speed'), speed, speedOut),
        homeBtn
      )
    );
    const el = h(
      'section',
      { class: 'panel', 'aria-label': 'Camera control' },
      Hub.panelHead('Camera control', ctx, 'ptz'),
      tabs,
      body,
      note,
      h('div', { class: 'panel-head' }, h('h2', null, 'Presets'), editBtn),
      presetBox
    );
    show();

    return {
      el,
      update() {},
      settingsChanged() {
        paintSpeed();
      },
      destroy() {
        offs.forEach((f) => f());
        clearTimeout(sendTimer);
        joystick.destroy();
        if (current && Hub.ptz.canControl(current)) Hub.ptz.stop(current);
        if (lease) lease.release();
      }
    };
  }

  Hub.panelFactories.cameras = createCameras;
  Hub.panelFactories.ptz = createPtz;
  Hub.panelTitles.cameras = 'Cameras';
  Hub.panelTitles.ptz = 'Camera control';
})();

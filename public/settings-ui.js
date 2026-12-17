'use strict';
/**
 * Settings screen, generated from the schema sent by the main process.
 * Each category has its own "Reset this category" button; the footer has "Reset all".
 * Layouts (saved pop-out window arrangements) live on their own tab and are not
 * affected by resets.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const h = Hub.h;

  let overlay = null;
  let currentTab = 'connection';
  let paneEl = null;
  let navEl = null;
  let devices = [];

  // Two-step button: first click asks for confirmation, second click runs the action.
  function confirmButton(label, confirmLabel, onConfirm, extraClass) {
    let timer = null;
    const btn = h('button', { class: 'btn small ' + (extraClass || ''), type: 'button' }, label);
    btn.addEventListener('click', () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        btn.textContent = label;
        btn.classList.remove('danger');
        onConfirm();
        return;
      }
      btn.textContent = confirmLabel;
      btn.classList.add('danger');
      timer = setTimeout(() => {
        timer = null;
        btn.textContent = label;
        btn.classList.remove('danger');
      }, 3500);
    });
    return btn;
  }

  Hub.confirmButton = confirmButton;

  async function loadDevices() {
    try {
      let list = await navigator.mediaDevices.enumerateDevices();
      if (list.some((d) => d.kind === 'videoinput' && !d.label)) {
        // Device names stay hidden until the app has opened a camera once.
        const tmp = await navigator.mediaDevices.getUserMedia({ video: true });
        tmp.getTracks().forEach((t) => t.stop());
        list = await navigator.mediaDevices.enumerateDevices();
      }
      devices = list.filter((d) => d.kind === 'videoinput');
      Hub.devices = devices;
    } catch (e) {
      devices = [];
      Hub.log('warn', 'Could not list capture devices: ' + e.message);
    }
  }

  function renderField(cat, f) {
    const value = Hub.settings[cat.id][f.key];
    const wrap = h('div', { class: 'field' });
    const add = (...nodes) => wrap.append(...nodes.filter(Boolean)); // Element.append(null) would print the word "null"
    const id = 'f-' + cat.id + '-' + f.key;
    const help = f.help ? h('div', { class: 'hint' }, f.help) : null;

    async function commit(v) {
      const r = await window.hub.setSetting(cat.id, f.key, v);
      if (!r.ok) Hub.log('error', 'Could not save setting: ' + r.error);
    }

    if (f.type === 'bool') {
      const input = h('input', { type: 'checkbox', id });
      input.checked = !!value;
      input.addEventListener('change', () => commit(input.checked));
      add(h('label', { class: 'check', for: id }, input, f.label), help);
    } else if (f.type === 'select') {
      const select = h('select', { id });
      for (const [v, label] of f.options) {
        const opt = h('option', { value: v }, label);
        if (v === value) opt.selected = true;
        select.append(opt);
      }
      select.addEventListener('change', () => commit(select.value));
      add(h('label', { for: id }, f.label), select, help);
    } else if (f.type === 'text') {
      const input = h('input', { type: 'text', id, value });
      input.addEventListener('change', () => commit(input.value));
      add(h('label', { for: id }, f.label), input, help);
    } else if (f.type === 'device') {
      const select = h('select', { id }, h('option', { value: '' }, 'None selected'));
      for (const d of devices) {
        const opt = h('option', { value: d.deviceId }, d.label || 'Video input');
        if (d.deviceId === value) opt.selected = true;
        select.append(opt);
      }
      select.addEventListener('change', () => commit(select.value));
      const refresh = h(
        'button',
        {
          class: 'btn small',
          type: 'button',
          onclick: async () => {
            await loadDevices();
            renderPane();
          }
        },
        'Refresh list'
      );
      add(h('label', { for: id }, f.label), h('div', { class: 'row' }, select, refresh), help);
    } else if (f.type === 'range') {
      const input = h('input', { type: 'range', class: 'slider', id, min: f.min, max: f.max, step: f.step || 1 });
      input.value = value;
      const out = h('output', { class: 'range-val', for: id }, String(value));
      const paint = () => {
        out.textContent = input.value;
        input.style.setProperty('--pct', ((input.value - input.min) / (input.max - input.min)) * 100 + '%');
      };
      paint();
      input.addEventListener('input', paint);
      input.addEventListener('change', () => commit(Number(input.value)));
      add(h('label', { for: id }, f.label), h('div', { class: 'row' }, input, out), help);
    } else if (f.type === 'action') {
      add(h('button', { class: 'btn small', type: 'button', onclick: () => window.hub.connect() }, f.label), help);
    }

    return wrap;
  }

  function renderCategory(cat) {
    const head = h(
      'div',
      { class: 'pane-head' },
      h('h3', null, cat.label),
      confirmButton('Reset this category', 'Click again to reset', () => window.hub.resetCategory(cat.id))
    );
    return [head, ...cat.fields.map((f) => renderField(cat, f))];
  }

  function renderLayouts() {
    const nameInput = h('input', { type: 'text', id: 'layout-name', placeholder: 'For example: Sunday service' });
    const save = h(
      'button',
      {
        class: 'btn small',
        type: 'button',
        onclick: async () => {
          const r = Hub.windows.saveLayout(nameInput.value);
          if (!r.ok) Hub.log('error', r.error);
          else nameInput.value = '';
        }
      },
      'Save current windows'
    );
    const names = Object.keys(Hub.windows.layouts()).sort();
    const list = h('ul', { class: 'layout-list' });
    for (const name of names) {
      list.append(
        h(
          'li',
          null,
          h('span', null, name),
          h(
            'span',
            { class: 'row' },
            h(
              'button',
              {
                class: 'btn small',
                type: 'button',
                onclick: () => {
                  const r = Hub.windows.loadLayout(name);
                  if (!r.ok) Hub.log('error', r.error);
                }
              },
              'Load'
            ),
            confirmButton('Delete', 'Click again to delete', () => Hub.windows.deleteLayout(name))
          )
        )
      );
    }
    return [
      h('div', { class: 'pane-head' }, h('h3', null, 'Saved layouts')),
      h('div', { class: 'hint' }, 'A layout remembers which panels are popped out, and where their windows sit. Loading one opens those windows (your browser may ask you to allow pop-ups). Layouts are saved in this browser on this computer, and resetting settings never deletes them.'),
      h('div', { class: 'field' }, h('label', { for: 'layout-name' }, 'Layout name'), h('div', { class: 'row' }, nameInput, save)),
      names.length ? list : h('p', { class: 'hint' }, 'No saved layouts yet. Pop out a panel to another monitor, then save the arrangement here.')
    ];
  }

  function renderPane() {
    if (!overlay) return;
    paneEl.replaceChildren();
    const put = (nodes) => paneEl.append(...nodes.filter(Boolean)); // a null in the list would print the word "null"
    if (currentTab === 'layouts') {
      put(renderLayouts());
    } else if (currentTab === 'health') {
      put(Hub.renderHealthPane());
    } else if (currentTab === 'system') {
      put(Hub.renderSystemPane());
    } else if (currentTab === 'stills') {
      put(Hub.renderStillsPane());
    } else if (currentTab === 'cameras') {
      put(Hub.renderCamerasPane(devices, async () => {
        await loadDevices();
        renderPane();
      }));
    } else {
      const cat = Hub.schema.find((c) => c.id === currentTab) || Hub.schema[0];
      put(renderCategory(cat));
      if (cat.id === 'multiview' && Hub.settings.multiview.mode === 'cameras') put(Hub.renderBoxAssign(renderPane));
    }
    for (const b of navEl.querySelectorAll('button')) {
      if (b.dataset.tab === currentTab) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  Hub.refreshSettingsUI = function () {
    if (overlay) renderPane();
  };

  Hub.closeSettings = function () {
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
  };

  Hub.openSettings = async function (tab) {
    if (overlay) Hub.closeSettings();
    currentTab = tab || 'connection';
    await loadDevices();

    navEl = h('nav', { class: 'nav', 'aria-label': 'Settings sections' });
    for (const c of Hub.schema) {
      const b = h('button', { type: 'button', onclick: () => ((currentTab = c.id), renderPane()) }, c.label);
      b.dataset.tab = c.id;
      navEl.append(b);
      if (c.id === 'multiview') {
        const cb = h('button', { type: 'button', onclick: () => ((currentTab = 'cameras'), renderPane()) }, 'Cameras');
        cb.dataset.tab = 'cameras';
        navEl.append(cb);
        const sb = h('button', { type: 'button', onclick: () => ((currentTab = 'stills'), renderPane()) }, 'Stills');
        sb.dataset.tab = 'stills';
        navEl.append(sb);
      }
    }
    const layoutsBtn = h('button', { type: 'button', onclick: () => ((currentTab = 'layouts'), renderPane()) }, 'Layouts');
    layoutsBtn.dataset.tab = 'layouts';
    navEl.append(layoutsBtn);
    const healthBtn = h('button', { type: 'button', onclick: () => ((currentTab = 'health'), renderPane()) }, 'Health');
    healthBtn.dataset.tab = 'health';
    navEl.append(healthBtn);
    const systemBtn = h('button', { type: 'button', onclick: () => ((currentTab = 'system'), renderPane()) }, 'System');
    systemBtn.dataset.tab = 'system';
    navEl.append(systemBtn);

    paneEl = h('div', { class: 'pane' });
    const close = h('button', { class: 'btn small', type: 'button', onclick: Hub.closeSettings }, 'Close');
    const modal = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' },
      h('div', { class: 'modal-head' }, h('h2', null, 'Settings'), close),
      h('div', { class: 'modal-body' }, navEl, paneEl),
      h(
        'div',
        { class: 'modal-foot' },
        h('span', { class: 'hint' }, 'Changes save automatically.'),
        confirmButton('Reset all settings', 'Click again to reset everything', () => window.hub.resetAll())
      )
    );
    overlay = h('div', { class: 'overlay' }, modal);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) Hub.closeSettings();
    });
    document.body.append(overlay);
    renderPane();
    close.focus();
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay) Hub.closeSettings();
  });
})();

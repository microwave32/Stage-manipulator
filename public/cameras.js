'use strict';
/**
 * Camera list, the selected camera (shared by every window), and saved presets.
 * The list itself lives on the server. The selection and presets live in this browser.
 */
(function () {
  const Hub = (window.Hub = window.Hub || {});
  const SELECTED_KEY = 'stageTrellis.selectedCamera';
  const PRESET_COUNT = 8;
  let list = [];
  let selected = '';
  let channel = null;
  const listCallbacks = new Set();
  const selectCallbacks = new Set();

  try {
    selected = localStorage.getItem(SELECTED_KEY) || '';
  } catch (e) {
    selected = '';
  }
  try {
    channel = new BroadcastChannel('stagetrellis-camera');
    channel.onmessage = (e) => {
      if (e.data && e.data.type === 'select' && typeof e.data.id === 'string') {
        selected = e.data.id;
        selectCallbacks.forEach((cb) => cb(selected));
      }
    };
  } catch (e) {
    channel = null;
  }

  function ensureSelected() {
    if (!list.some((c) => c.id === selected)) selected = list[0] ? list[0].id : '';
  }

  function presetKey(id) {
    return 'stageTrellis.presets.' + id;
  }

  function readPresets(id) {
    try {
      const v = JSON.parse(localStorage.getItem(presetKey(id)) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) {
      return [];
    }
  }

  Hub.cams = {
    PRESET_COUNT,
    list: () => list,
    selectedId() {
      ensureSelected();
      return selected;
    },
    selected() {
      ensureSelected();
      return list.find((c) => c.id === selected) || null;
    },
    select(id) {
      if (!list.some((c) => c.id === id)) return;
      selected = id;
      try {
        localStorage.setItem(SELECTED_KEY, id);
      } catch (e) {
        /* private mode: selection simply isn't remembered */
      }
      if (channel) channel.postMessage({ type: 'select', id });
      selectCallbacks.forEach((cb) => cb(selected));
    },
    set(newList) {
      const next = Array.isArray(newList) ? newList : [];
      if (JSON.stringify(next) === JSON.stringify(list)) return;
      list = JSON.parse(JSON.stringify(next));
      ensureSelected();
      listCallbacks.forEach((cb) => cb(list));
    },
    onList: (cb) => (listCallbacks.add(cb), () => listCallbacks.delete(cb)),
    onSelect: (cb) => (selectCallbacks.add(cb), () => selectCallbacks.delete(cb)),

    /** Always PRESET_COUNT entries of { name, data }. data is only used by USB cameras. */
    presets(id) {
      const saved = readPresets(id);
      return Array.from({ length: PRESET_COUNT }, (_, i) => ({
        name: (saved[i] && typeof saved[i].name === 'string' && saved[i].name) || '',
        data: (saved[i] && saved[i].data) || null
      }));
    },
    setPreset(id, index, patch) {
      const all = Hub.cams.presets(id);
      all[index] = { ...all[index], ...patch };
      try {
        localStorage.setItem(presetKey(id), JSON.stringify(all));
      } catch (e) {
        Hub.log('warn', 'This browser would not let StageTrellis save the preset');
      }
    }
  };
})();

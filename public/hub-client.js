'use strict';
/**
 * Browser-side connection to the StageTrellis server.
 * Exposes window.hub with the calls the panels use. Events arrive over one Server-Sent Events stream
 * (the browser reconnects it automatically); commands go out as small POST requests.
 */
(function () {
  const EVENTS = ['atem:state', 'settings:changed', 'log:entry', 'cameras:changed', 'stills:changed', 'factory-reset'];
  const handlers = {};
  const statusCallbacks = new Set();
  const statsCallbacks = new Set();
  const pageId = Math.random().toString(36).slice(2, 10);
  let channel = null;

  for (const name of EVENTS) handlers[name] = new Set();

  const stream = new EventSource('/events');
  for (const name of EVENTS) {
    stream.addEventListener(name, (e) => {
      let payload;
      try {
        payload = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      handlers[name].forEach((cb) => cb(payload));
    });
  }
  stream.onopen = () => statusCallbacks.forEach((cb) => cb(true));
  stream.onerror = () => statusCallbacks.forEach((cb) => cb(false));

  async function rpc(method, ...args) {
    let res;
    try {
      res = await fetch('/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, args })
      });
    } catch (e) {
      throw new Error('Lost connection to the StageTrellis program');
    }
    let body;
    try {
      body = await res.json();
    } catch (e) {
      throw new Error('Unexpected reply from the StageTrellis program');
    }
    if (!body.ok) throw new Error(body.error || 'Request failed');
    return body.result;
  }

  // Calls whose result the UI inspects return { ok, error } instead of throwing.
  async function safe(method, ...args) {
    try {
      return await rpc(method, ...args);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function subscribe(name, cb) {
    handlers[name].add(cb);
    return () => handlers[name].delete(cb);
  }

  // Pop-out windows share capture statistics through a BroadcastChannel.
  try {
    channel = new BroadcastChannel('stagetrellis-stats');
    channel.onmessage = (e) => statsCallbacks.forEach((cb) => cb(e.data));
  } catch (e) {
    channel = null;
  }

  window.hub = {
    bootstrap: () => rpc('bootstrap'),
    setSetting: (category, key, value) => safe('setSetting', category, key, value),
    resetCategory: (id) => safe('resetCategory', id),
    resetAll: () => safe('resetAll'),
    quit: () => safe('quit'),
    factoryReset: (word) => safe('factoryReset', word),
    onFactoryReset: (cb) => subscribe('factory-reset', cb),
    // Stops listening to the server (used on the goodbye screen so no "lost connection" message appears).
    disconnect: () => {
      stream.onerror = null;
      stream.close();
    },
    atem: (name, args) => safe('atem', name, args),
    connect: () => safe('connect'),
    metrics: () => rpc('metrics'),
    saveCameras: (list) => safe('saveCameras', list),
    ptz: (cameraId, action, args) => safe('ptz', cameraId, action, args),

    pageId,
    reportStats(rawStats) {
      const stats = { ...rawStats, src: pageId };
      statsCallbacks.forEach((cb) => cb(stats));
      if (channel) channel.postMessage(stats);
    },
    onStats: (cb) => (statsCallbacks.add(cb), () => statsCallbacks.delete(cb)),
    onAtemState: (cb) => subscribe('atem:state', cb),
    onSettings: (cb) => subscribe('settings:changed', cb),
    onLog: (cb) => subscribe('log:entry', cb),
    uploadStill: (name, base64) => safe('uploadStill', name, base64),
    removeStill: (id) => safe('removeStill', id),
    setActiveStill: (id) => safe('setActiveStill', id),
    atemUploadStill: (w, h, rgba) => safe('atemUploadStill', w, h, rgba),
    onStills: (cb) => subscribe('stills:changed', cb),
    onCameras: (cb) => subscribe('cameras:changed', cb),
    onServerStatus: (cb) => (statusCallbacks.add(cb), () => statusCallbacks.delete(cb))
  };
})();

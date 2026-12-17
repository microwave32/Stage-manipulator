'use strict';
const crypto = require('crypto');
/**
 * StageTrellis local server.
 *
 * Serves the browser app from /public and bridges it to the ATEM:
 *   GET  /events  - Server-Sent Events stream (ATEM state, settings changes, log lines)
 *   POST /rpc     - { method, args } -> { ok, result } (commands and settings)
 *
 * Security: by default it only listens on this computer (127.0.0.1) and only answers requests whose
 * Host is localhost, so websites you visit cannot drive your ATEM. Start with --lan to let other
 * devices on your network open it (anyone on that network can then control the ATEM).
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { SettingsStore, SCHEMA, MAX_STILLS } = require('./settings');
const { AtemManager } = require('./atem');
const { ViscaClient } = require('./visca');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const DATA_DIR_NAME = '.stagetrellis';
const LEGACY_DATA_DIR_NAME = '.command-hub'; // used by the earlier "Command Hub" builds

function defaultDataFile() {
  const custom = process.env.STAGETRELLIS_DATA || process.env.COMMAND_HUB_DATA;
  if (custom) return custom;
  const file = path.join(os.homedir(), DATA_DIR_NAME, 'settings.json');
  const old = path.join(os.homedir(), LEGACY_DATA_DIR_NAME, 'settings.json');
  try {
    // First start after upgrading: carry the old settings over once.
    if (!fs.existsSync(file) && fs.existsSync(old)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(old, file);
    }
  } catch (e) {
    /* start fresh */
  }
  return file;
}

/** Folders of earlier builds that a factory reset should also clear (only when the default location is in use). */
function legacyDataFile() {
  return path.join(os.homedir(), LEGACY_DATA_DIR_NAME, 'settings.json');
}

function createApp(opts = {}) {
  const publicDir = path.resolve(opts.publicDir || path.join(__dirname, '..', 'public'));
  const lan = !!opts.lan;
  const host = opts.host || (lan ? '0.0.0.0' : '127.0.0.1');
  // In LAN mode other devices must present this key (the link printed at start-up carries it).
  const accessKey = lan ? opts.accessKey || crypto.randomBytes(18).toString('hex') : null;
  const MAX_EVENT_CLIENTS = 40;
  const store = new SettingsStore(opts.dataFile || defaultDataFile());
  const stillsDir = path.join(path.dirname(store.file), 'stills');
  const atem = new AtemManager(opts.AtemClass ? { AtemClass: opts.AtemClass } : {});
  const visca = opts.visca || new ViscaClient();
  const clients = new Set();
  const logs = [];
  let reconnectTimer = null;
  let heartbeat = null;
  let lastCpu = process.cpuUsage();
  let lastTime = process.hrtime.bigint();

  // ------------------------------------------------------------ events out
  function broadcast(event, payload) {
    const msg = 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n';
    for (const res of clients) res.write(msg);
  }

  function logLine(level, message) {
    const entry = { time: Date.now(), level, message };
    logs.push(entry);
    if (logs.length > 200) logs.shift();
    broadcast('log:entry', entry);
  }

  atem.on('state', (snap) => broadcast('atem:state', snap));
  atem.on('log', (e) => logLine(e.level, e.message));

  function reconnect() {
    atem.disconnect();
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => atem.connect(store.get('connection', 'atemIp')), 300);
  }

  function onSettingChanged(category, key) {
    if (category === 'connection' && (key === 'atemIp' || key === 'autoConnect') && store.get('connection', 'autoConnect')) {
      reconnect();
    }
  }

  function metrics() {
    const now = process.hrtime.bigint();
    const cpu = process.cpuUsage();
    const wallUs = Number(now - lastTime) / 1000;
    const usedUs = cpu.user - lastCpu.user + (cpu.system - lastCpu.system);
    lastCpu = cpu;
    lastTime = now;
    return {
      cpu: wallUs > 0 ? Math.round((usedUs / wallUs) * 1000) / 10 : 0,
      memoryMb: Math.round(process.memoryUsage().rss / 1048576)
    };
  }

  // ------------------------------------------------------------ rpc methods
  function guarded(fn) {
    try {
      fn();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  const rpcMethods = {
    bootstrap: () => ({ version: require('../package.json').version, settings: store.getAll(), schema: SCHEMA, snapshot: atem.snapshot(), logs, cameras: store.getCameras(), stills: store.getStills() }),

    saveCameras: (list) =>
      guarded(() => {
        broadcast('cameras:changed', store.setCameras(list));
      }),

    // Stills: pictures for the STILL button. Only real JPEG/PNG data is accepted, under a name the server picks.
    uploadStill: (name, base64) =>
      guarded(() => {
        if (typeof base64 !== 'string' || base64.length > 8 * 1024 * 1024) throw new Error('That picture is too large');
        const data = Buffer.from(base64, 'base64');
        const png = data.length > 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        const jpg = data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
        if (!png && !jpg) throw new Error('Only JPEG and PNG pictures can be used');
        const id = crypto.randomBytes(6).toString('hex');
        const ext = png ? 'png' : 'jpg';
        const entry = { id, ext, name: String(name || 'Still').replace(/\.[a-z0-9]+$/i, '').slice(0, 40) || 'Still' };
        const list = store.getStills().list;
        if (list.length >= MAX_STILLS) throw new Error('You can keep up to ' + MAX_STILLS + ' stills. Remove one first.');
        fs.mkdirSync(stillsDir, { recursive: true });
        fs.writeFileSync(path.join(stillsDir, id + '.' + ext), data);
        broadcast('stills:changed', store.addStill(entry));
      }),

    removeStill: (id) =>
      guarded(() => {
        const { gone, stills } = store.removeStill(String(id));
        try {
          fs.unlinkSync(path.join(stillsDir, gone.id + '.' + gone.ext));
        } catch (e) {
          /* already gone */
        }
        broadcast('stills:changed', stills);
      }),

    setActiveStill: (id) =>
      guarded(() => {
        broadcast('stills:changed', store.setActiveStill(String(id)));
      }),

    // Sends a still to the ATEM's media pool (slot 1) and puts it on Media Player 1. Needs the ATEM.
    atemUploadStill: async (width, height, rgbaBase64) => {
      try {
        await atem.uploadStill(width, height, Buffer.from(String(rgbaBase64), 'base64'));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    // Network PTZ. Only cameras saved in the camera list can be addressed, so this can never be pointed at an arbitrary host.
    ptz: async (cameraId, action, args) => {
      if (store.get('connection', 'lockPanel')) {
        return { ok: false, error: 'Switcher Lock Panel is engaged. No movement allowed.' };
      }
      try {
        const cam = store.getCameras().find((c) => c.id === cameraId);
        if (!cam) return { ok: false, error: 'Unknown camera' };
        if (!cam.ptz.type.startsWith('visca')) return { ok: false, error: cam.name + ' is not set up for network control' };
        await visca.run(cam, String(action), args && typeof args === 'object' ? args : {});
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    setSetting: (category, key, value) =>
      guarded(() => {
        store.set(category, key, value);
        onSettingChanged(category, key);
        broadcast('settings:changed', store.getAll());
      }),

    resetCategory: (id) =>
      guarded(() => {
        store.resetCategory(id);
        onSettingChanged(id, 'atemIp');
        broadcast('settings:changed', store.getAll());
        logLine('info', 'Reset settings category: ' + id);
      }),

    resetAll: () =>
      guarded(() => {
        store.resetAll();
        onSettingChanged('connection', 'atemIp');
        broadcast('settings:changed', store.getAll());
        logLine('info', 'All settings reset to defaults');
      }),

    atem: async (name, args) => {
      try {
        await atem.command(String(name), args && typeof args === 'object' ? args : {});
        return { ok: true };
      } catch (err) {
        logLine('error', 'Command "' + name + '" failed: ' + err.message);
        return { ok: false, error: err.message };
      }
    },

    connect: () => {
      reconnect();
      return { ok: true };
    },

    // Saves everything, then stops the program shortly after replying (so the browser gets its answer).
    quit: () => {
      if (!store.flush()) return { ok: false, error: 'Your settings could not be saved, so the program was not closed.' };
      logLine('info', 'Quit requested');
      scheduleExit();
      return { ok: true };
    },

    // Wipes every saved file, tells every open window to wipe its own browser data, then stops the program.
    factoryReset: (confirmation) => {
      if (confirmation !== 'RESET') return { ok: false, error: 'Type RESET to confirm' };
      const failed = store.wipe();
      if (!opts.dataFile && !process.env.STAGETRELLIS_DATA && !process.env.COMMAND_HUB_DATA) {
        const old = new SettingsStore(legacyDataFile());
        failed.push(...old.wipe());
      }
      logLine('warn', 'Factory reset: all saved data deleted');
      broadcast('factory-reset', {});
      scheduleExit();
      return failed.length ? { ok: false, error: 'Some files could not be deleted: ' + failed.join(', ') } : { ok: true };
    },

    metrics
  };

  // ------------------------------------------------------------ http plumbing
  function hostOk(req) {
    if (lan) return true;
    const name = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    return name === 'localhost' || name === '127.0.0.1' || name === '[::1]';
  }

  const LOCAL_NAMES = ['localhost', '127.0.0.1', '[::1]'];
  const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

  function sameKey(given) {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(String(accessKey));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** In LAN mode: this computer's own browser (really on localhost) needs no key; everyone else does. */
  function authorised(req, res, url) {
    if (!lan) return true;
    const name = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (LOCAL_NAMES.includes(name) && isLoopback(req.socket.remoteAddress)) return true;
    const cookie = /(?:^|;\s*)hubkey=([0-9a-f]+)/.exec(req.headers.cookie || '');
    if (cookie && sameKey(cookie[1])) return true;
    const given = url.searchParams.get('key');
    if (given && sameKey(given) && req.method === 'GET') {
      url.searchParams.delete('key');
      res.writeHead(302, {
        'Set-Cookie': 'hubkey=' + accessKey + '; HttpOnly; SameSite=Strict; Path=/',
        Location: url.pathname + (url.search || ''),
        'Cache-Control': 'no-store'
      });
      res.end();
      return false;
    }
    send(res, 401, 'StageTrellis needs its access link. Open the link printed in the StageTrellis window on the computer running it.');
    return false;
  }

  function originOk(req) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return false; // another site, or another port on this machine
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch (e) {
      return false;
    }
  }

  // Sent with every response. Stops the page being framed by another site, stops other sites reading
  // its files, and limits what the page may load or ask the browser for.
  const SECURITY_HEADERS = {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), window-management=(self)'
  };

  function send(res, status, body, type) {
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': type || 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(body);
  }

  function readBody(req, maxBody = 65536) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > maxBody) {
          reject(new Error('Request too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function serveStatic(req, res) {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch (e) {
      return send(res, 400, 'Bad request');
    }
    const still = /^\/stills\/([0-9a-f]{12})\.(jpg|png)$/.exec(pathname);
    if (still) {
      if (!store.getStills().list.some((s) => s.id === still[1] && s.ext === still[2])) return send(res, 404, 'Not found');
      return fs.readFile(path.join(stillsDir, still[1] + '.' + still[2]), (err, data) => {
        if (err) return send(res, 404, 'Not found');
        send(res, 200, req.method === 'HEAD' ? '' : data, still[2] === 'png' ? 'image/png' : 'image/jpeg');
      });
    }
    if (pathname === '/') pathname = '/index.html';
    const full = path.normalize(path.join(publicDir, pathname));
    if (full !== publicDir && !full.startsWith(publicDir + path.sep)) return send(res, 404, 'Not found');
    fs.readFile(full, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, req.method === 'HEAD' ? '' : data, MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
    });
  }

  async function handleRpc(req, res) {
    if (!String(req.headers['content-type'] || '').includes('application/json')) return send(res, 415, 'Expected JSON');
    let payload;
    try {
      payload = JSON.parse(await readBody(req, 16 * 1024 * 1024)); // big enough for an uploaded still
    } catch (e) {
      return send(res, 400, JSON.stringify({ ok: false, error: 'Bad request' }), 'application/json');
    }
    const method = payload && payload.method;
    const args = payload && Array.isArray(payload.args) ? payload.args : [];
    if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(rpcMethods, method)) {
      return send(res, 400, JSON.stringify({ ok: false, error: 'Unknown method' }), 'application/json');
    }
    try {
      const result = await rpcMethods[method](...args);
      send(res, 200, JSON.stringify({ ok: true, result }), 'application/json');
    } catch (err) {
      send(res, 500, JSON.stringify({ ok: false, error: err.message }), 'application/json');
    }
  }

  const server = http.createServer((req, res) => {
    if (!hostOk(req)) return send(res, 403, 'Forbidden');
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch (e) {
      return send(res, 400, 'Bad request');
    }
    if (!authorised(req, res, url)) return;
    const pathname = url.pathname;

    if (pathname === '/events' && req.method === 'GET') {
      if (!originOk(req)) return send(res, 403, 'Forbidden');
      if (clients.size >= MAX_EVENT_CLIENTS) return send(res, 503, 'Too many open windows');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      res.write('retry: 2000\n\n: connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (pathname === '/rpc') {
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed');
      if (!originOk(req)) return send(res, 403, 'Forbidden');
      handleRpc(req, res);
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);
    send(res, 405, 'Method not allowed');
  });

  // ------------------------------------------------------------ lifecycle
  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.port === undefined ? 3000 : opts.port, host, () => {
        server.removeListener('error', reject);
        heartbeat = setInterval(() => {
          for (const res of clients) res.write(': ping\n\n');
        }, 15000);
        heartbeat.unref();
        logLine('info', 'StageTrellis started');
        if (opts.autoConnect !== false && store.get('connection', 'autoConnect')) atem.connect(store.get('connection', 'atemIp'));
        resolve({ port: server.address().port, host });
      });
    });
  }

  // The command-line launcher passes onQuit; tests leave it out so nothing exits.
  function scheduleExit() {
    setTimeout(() => {
      const leave = () => {
        if (typeof opts.onQuit === 'function') opts.onQuit();
      };
      setTimeout(leave, 2000).unref(); // never hang on a slow shutdown: the window must close
      close().then(leave, leave);
    }, 400).unref();
  }

  function close() {
    clearInterval(heartbeat);
    clearTimeout(reconnectTimer);
    for (const res of clients) res.end();
    clients.clear();
    atem.disconnect();
    visca.close();
    store.flush();
    return new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(() => resolve());
    });
  }

  return { server, start, close, store, atem, broadcast, accessKey };
}

// ---------------------------------------------------------------- command line
function openBrowser(url) {
  try {
    let child;
    if (process.platform === 'win32') child = spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
    else if (process.platform === 'darwin') child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    else child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch (e) {
    /* the address is printed anyway */
  }
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

function main() {
  const lan = process.argv.includes('--lan');
  const port = Number(process.env.PORT) || 3000;
  const app = createApp({ lan, port, onQuit: () => process.exit(0), accessKey: process.env.HUB_KEY && /^[0-9a-f]{16,64}$/.test(process.env.HUB_KEY) ? process.env.HUB_KEY : undefined });
  app
    .start()
    .then((info) => {
      const url = 'http://localhost:' + info.port;
      console.log('');
      console.log('  StageTrellis is running.');
      console.log('  Open ' + url + ' in Chrome or Edge (it should open by itself).');
      if (lan) {
        for (const ip of lanAddresses()) console.log('  Other devices on your network: http://' + ip + ':' + info.port + '/?key=' + app.accessKey);
        console.log('  (That link contains a private key. Only share it with people you trust. It changes each time you start.)');
      }
      console.log('');
      console.log('  Leave this window open while you use it. To stop, press Quit in StageTrellis (this window closes by itself).');
      console.log('');
      if (!process.env.NO_OPEN) openBrowser(url);
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error('Port ' + port + ' is already in use. StageTrellis may already be running in another window.');
        console.error('Close that window, or choose another port. For example (Windows): set PORT=3100 && npm start');
      } else {
        console.error('Could not start: ' + err.message);
      }
      process.exit(1);
    });
  process.on('SIGINT', () => app.close().then(() => process.exit(0)));
}

if (require.main === module) main();

module.exports = { createApp };

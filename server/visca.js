'use strict';
/**
 * VISCA over IP for network PTZ cameras.
 *
 * Two common flavours are supported:
 *   visca-sony: UDP, default port 52381, every message wrapped in an 8-byte VISCA-over-IP header
 *               (Sony and many cameras that follow the Sony specification).
 *   visca-raw : UDP, default port 1259, bare VISCA bytes (PTZOptics and similar).
 *
 * Messages are fire-and-forget. Replies from the camera are ignored.
 */
const dgram = require('dgram');

const MODES = {
  'visca-sony': { port: 52381, header: true },
  'visca-raw': { port: 1259, header: false }
};
const MAX_PAN_SPEED = 0x18;
const MAX_TILT_SPEED = 0x14;

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function speedFor(v, max) {
  return clamp(Math.round(Math.abs(v) * (max - 1)) + 1, 1, max);
}

/** pan: -1 (left) .. 1 (right). tilt: -1 (down) .. 1 (up). 0 stops that axis. */
function panTilt(pan, tilt) {
  const p = clamp(Number(pan) || 0, -1, 1);
  const t = clamp(Number(tilt) || 0, -1, 1);
  const panDir = p === 0 ? 0x03 : p < 0 ? 0x01 : 0x02;
  const tiltDir = t === 0 ? 0x03 : t > 0 ? 0x01 : 0x02;
  return Buffer.from([0x81, 0x01, 0x06, 0x01, speedFor(p, MAX_PAN_SPEED), speedFor(t, MAX_TILT_SPEED), panDir, tiltDir, 0xff]);
}

/** v: -1 (wide) .. 1 (tele). 0 stops. */
function zoom(v) {
  const z = clamp(Number(v) || 0, -1, 1);
  let b = 0x00;
  if (z > 0) b = 0x20 | clamp(Math.round(z * 7), 0, 7);
  else if (z < 0) b = 0x30 | clamp(Math.round(-z * 7), 0, 7);
  return Buffer.from([0x81, 0x01, 0x04, 0x07, b, 0xff]);
}

function home() {
  return Buffer.from([0x81, 0x01, 0x06, 0x04, 0xff]);
}

function preset(kind, n) {
  const slot = Number(n);
  if (!Number.isInteger(slot) || slot < 0 || slot > 15) throw new Error('Preset number must be 0 to 15');
  return Buffer.from([0x81, 0x01, 0x04, 0x3f, kind === 'save' ? 0x01 : 0x02, slot, 0xff]);
}

function withHeader(payload, type, seq) {
  const head = Buffer.alloc(8);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(payload.length, 2);
  head.writeUInt32BE(seq >>> 0, 4);
  return Buffer.concat([head, payload]);
}

class ViscaClient {
  constructor() {
    this.socket = null;
    this.seq = new Map();
    this.resetDone = new Set();
  }

  _socket() {
    if (!this.socket) {
      this.socket = dgram.createSocket('udp4');
      this.socket.on('error', () => {});
      if (typeof this.socket.unref === 'function') this.socket.unref();
    }
    return this.socket;
  }

  _send(buf, ip, port) {
    return new Promise((resolve, reject) => {
      this._socket().send(buf, port, ip, (err) => (err ? reject(err) : resolve()));
    });
  }

  async _sendVisca(cam, payload) {
    const mode = MODES[cam.ptz.type];
    const port = cam.ptz.port || mode.port;
    const ip = cam.ptz.ip;
    if (!mode.header) return this._send(payload, ip, port);

    const key = ip + ':' + port;
    if (!this.resetDone.has(key)) {
      // The Sony style asks for a sequence-number reset before the first command.
      await this._send(withHeader(Buffer.from([0x01]), 0x0200, 0), ip, port);
      this.resetDone.add(key);
      this.seq.set(key, 0);
    }
    const seq = (this.seq.get(key) || 0) + 1;
    this.seq.set(key, seq);
    return this._send(withHeader(payload, 0x0100, seq), ip, port);
  }

  /** action: move {pan,tilt} | zoom {v} | stop | home | recall {n} | save {n} */
  async run(cam, action, args = {}) {
    if (!cam || !cam.ptz || !MODES[cam.ptz.type]) throw new Error('This camera is not set up for network control');
    if (!cam.ptz.ip) throw new Error('No IP address is set for ' + cam.name);
    switch (action) {
      case 'move':
        return this._sendVisca(cam, panTilt(args.pan, args.tilt));
      case 'zoom':
        return this._sendVisca(cam, zoom(args.v));
      case 'stop':
        await this._sendVisca(cam, panTilt(0, 0));
        return this._sendVisca(cam, zoom(0));
      case 'home':
        return this._sendVisca(cam, home());
      case 'recall':
        return this._sendVisca(cam, preset('recall', args.n));
      case 'save':
        return this._sendVisca(cam, preset('save', args.n));
      default:
        throw new Error('Unknown camera action: ' + action);
    }
  }

  close() {
    if (this.socket) {
      try {
        this.socket.close();
      } catch (e) {
        /* already closed */
      }
      this.socket = null;
    }
  }
}

module.exports = { ViscaClient, MODES, panTilt, zoom, home, preset, withHeader };

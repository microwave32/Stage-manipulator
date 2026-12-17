'use strict';
/**
 * ATEM connection manager.
 *
 * Wraps the "atem-connection" library, turns its large state object into a small
 * plain snapshot the UI can render, and exposes a single command() entry point.
 *
 * The library is loaded lazily, and can be replaced in tests via { AtemClass }.
 * Every state read is defensive, because field names differ a little between
 * library versions. Anything unexpected is reported to the activity log
 * instead of crashing the app.
 */
const { EventEmitter } = require('events');

// Transition styles as the ATEM numbers them.
const STYLE_NAMES = ['mix', 'dip', 'wipe', 'DVE', 'stinger']; // the library's own key for DVE is upper case
const RATE_SETTERS = ['setMixTransitionSettings', 'setDipTransitionSettings', 'setWipeTransitionSettings', 'setDVETransitionSettings'];

function clampInt(value, min, max) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) throw new Error('Expected a number');
  return Math.min(max, Math.max(min, n));
}

class AtemManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.AtemClass = options.AtemClass || null;
    this.atem = null;
    this.ip = '';
    this.connected = false;
    this.wantConnected = false;
    this.lastError = '';
    this._stateTimer = null;
    this._retryTimer = null;
  }

  _log(level, message) {
    this.emit('log', { level, message });
  }

  _createAtem() {
    if (!this.AtemClass) {
      // Loaded here so the rest of the app (and tests) work without the library installed.
      this.AtemClass = require('atem-connection').Atem;
    }
    const atem = new this.AtemClass();
    atem.on('connected', () => {
      this.connected = true;
      this.lastError = '';
      this._log('info', 'Connected to ATEM at ' + this.ip);
      this.emit('state', this.snapshot());
    });
    atem.on('disconnected', () => {
      this.connected = false;
      this._log('warn', 'ATEM disconnected');
      this.emit('state', this.snapshot());
      this._scheduleRetry();
    });
    atem.on('error', (err) => {
      this.lastError = String((err && err.message) || err);
      this._log('error', 'ATEM error: ' + this.lastError);
      this.emit('state', this.snapshot());
    });
    atem.on('stateChanged', () => this._scheduleState());
    return atem;
  }

  connect(ip) {
    if (ip) this.ip = ip;
    if (!this.ip) {
      this._log('error', 'No ATEM IP address set');
      return;
    }
    this.wantConnected = true;
    clearTimeout(this._retryTimer);
    try {
      if (!this.atem) this.atem = this._createAtem();
      this._log('info', 'Connecting to ATEM at ' + this.ip + ' ...');
      const result = this.atem.connect(this.ip);
      if (result && typeof result.catch === 'function') {
        result.catch((e) => {
          this.lastError = String((e && e.message) || e);
          this._log('error', 'Could not connect: ' + this.lastError);
          this.emit('state', this.snapshot());
          this._scheduleRetry();
        });
      }
    } catch (e) {
      this.lastError = String((e && e.message) || e);
      this._log('error', 'Could not start ATEM connection: ' + this.lastError);
      this.emit('state', this.snapshot());
    }
    this.emit('state', this.snapshot());
  }

  disconnect() {
    this.wantConnected = false;
    clearTimeout(this._retryTimer);
    if (this.atem && typeof this.atem.disconnect === 'function') {
      try {
        this.atem.disconnect();
      } catch (e) {
        /* ignore */
      }
    }
    this.connected = false;
    this.emit('state', this.snapshot());
  }

  _scheduleRetry() {
    if (!this.wantConnected) return;
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => {
      if (this.wantConnected && !this.connected) this.connect();
    }, 3000);
  }

  _scheduleState() {
    if (this._stateTimer) return;
    this._stateTimer = setTimeout(() => {
      this._stateTimer = null;
      this.emit('state', this.snapshot());
    }, 30);
  }

  /** A small plain-object view of the ATEM state for the UI. */
  snapshot() {
    const base = {
      connected: this.connected,
      ip: this.ip,
      error: this.lastError,
      model: '',
      me: null,
      inputs: [],
      dsk: [],
      macros: [],
      audio: []
    };
    const st = this.atem && this.atem.state;
    if (!this.connected || !st) return base;

    try {
      base.model = (st.info && (st.info.productIdentifier || st.info.model)) || 'ATEM';

      const inputsObj = st.inputs || {};
      base.inputs = Object.keys(inputsObj)
        .map(Number)
        .filter((id) => id >= 1 && id <= 40)
        .sort((a, b) => a - b)
        .map((id) => ({
          id,
          shortName: inputsObj[id].shortName || 'IN ' + id,
          longName: inputsObj[id].longName || ''
        }));

      const mes = st.video && st.video.mixEffects;
      const me = Array.isArray(mes) ? mes[0] : mes && mes[0];
      if (me) {
        const props = me.transitionProperties || {};
        const style = props.nextStyle !== undefined ? props.nextStyle : props.style !== undefined ? props.style : 0;
        const settings = me.transitionSettings || {};
        const styleSettings = settings[STYLE_NAMES[style]] || {};
        const ftb = me.fadeToBlack || {};
        base.me = {
          program: me.programInput,
          preview: me.previewInput,
          style,
          rate: typeof styleSettings.rate === 'number' ? styleSettings.rate : null,
          inTransition: !!(me.transitionPosition && me.transitionPosition.inTransition),
          ftbFullyBlack: !!ftb.isFullyBlack,
          ftbInTransition: !!ftb.inTransition
        };
      }

      const dsks = st.video && st.video.downstreamKeyers;
      const dskList = Array.isArray(dsks) ? dsks : dsks ? Object.values(dsks) : [];
      base.dsk = dskList.map((k) => ({ onAir: !!(k && k.onAir), inTransition: !!(k && k.inTransition) }));

      const macroProps = st.macro && st.macro.macroProperties;
      const macroList = Array.isArray(macroProps) ? macroProps : macroProps ? Object.values(macroProps) : [];
      base.macros = macroList
        .map((m, index) => ({ index, name: m && m.name, used: !!(m && m.isUsed) }))
        .filter((m) => m.used)
        .map((m) => ({ index: m.index, name: m.name || 'Macro ' + (m.index + 1) }));
      // Classic audio mixer (ATEM Mini family). Mic inputs are 1001 and 1002.
      const channels = st.audio && st.audio.channels;
      if (channels && typeof channels === 'object') {
        base.audio = Object.keys(channels)
          .map(Number)
          .filter((id) => Number.isFinite(id) && channels[id])
          .sort((a, b) => a - b)
          .map((id) => {
            const c = channels[id];
            const input = inputsObj[id];
            return {
              id,
              name: id >= 1000 ? 'MIC ' + (id - 1000) : (input && input.shortName) || 'IN ' + id,
              gain: typeof c.gain === 'number' ? c.gain : 0,
              mixOption: typeof c.mixOption === 'number' ? c.mixOption : 1
            };
          });
      }
    } catch (e) {
      this._log('error', 'Could not read ATEM state: ' + e.message);
    }
    const mode = this.atem && this.atem.videoMode;
    if (mode && mode.width && mode.height) base.stillResolution = { width: mode.width, height: mode.height };
    return base;
  }

  /**
   * Puts a picture in the ATEM's media pool (slot 1) and shows it on Media Player 1.
   * rgba is width*height*4 bytes at the ATEM's own video size.
   */
  async uploadStill(width, height, rgba) {
    if (!this.connected || !this.atem) throw new Error('Not connected to the ATEM');
    const a = this.atem;
    if (typeof a.uploadStill !== 'function') throw new Error('This version of the ATEM library cannot upload pictures. Load the still with ATEM Software Control instead.');
    const mode = a.videoMode;
    if (!mode || !mode.width || !mode.height) throw new Error('The ATEM has not reported its video format yet. Try again in a moment.');
    if (width !== mode.width || height !== mode.height || rgba.length !== width * height * 4) {
      throw new Error('The picture must be ' + mode.width + 'x' + mode.height + ' for this ATEM');
    }
    // This version of the library takes plain RGBA pixels and does the colour conversion itself.
    await a.uploadStill(0, rgba, 'StageTrellis still', '');
    await a.setMediaPlayerSource({ sourceType: 1, stillIndex: 0 }, 0); // 1 = Still
    this._log('info', 'Sent the still to the ATEM (Media Player 1)');
  }

  _meState(a) {
    return (a.state && a.state.video && a.state.video.mixEffects && a.state.video.mixEffects[0]) || {};
  }

  /** If Fade to Black is on the output is black, so no transition could ever be seen. Turn it off first. */
  async _clearFtb(a, me) {
    const ftb = this._meState(a).fadeToBlack;
    if (ftb && (ftb.isFullyBlack || ftb.inTransition)) {
      await a.fadeToBlack(me);
      this._log('info', 'Fade to black was on, so it was turned off to bring the picture back');
    }
  }

  /** Starts an Auto transition, makes sure it will include the background, and says why if nothing happens. */
  async _autoTransition(a, me) {
    const st = this._meState(a);
    const props = st.transitionProperties || {};
    const selection = Array.isArray(props.nextSelection) ? props.nextSelection : [1];
    if (!selection.includes(1)) {
      await a.setTransitionStyle({ nextSelection: [1, ...selection] }, me);
      this._log('info', 'The next transition did not include the background, so it was added');
    }
    const before = { program: st.programInput, preview: st.previewInput };
    if (before.program === before.preview) this._log('warn', 'Program and Preview are the same input, so an Auto transition has nothing to change');
    await a.autoTransition(me);
    // Check that the ATEM really started it, and explain if it did not.
    setTimeout(() => {
      try {
        const now = this._meState(a);
        const moved = (now.transitionPosition && (now.transitionPosition.inTransition || now.transitionPosition.handlePosition > 0)) || now.programInput !== before.program;
        if (!moved && before.program !== before.preview) {
          this._log('warn', 'The ATEM did not start the transition. Check that Fade to Black is off and that no other transition is already running.');
        }
      } catch (e) {
        /* diagnostics only */
      }
    }, 700);
  }

  /** Runs one named command. Throws a readable Error on failure. */
  async command(name, args = {}) {
    if (!this.connected || !this.atem) throw new Error('Not connected to the ATEM');
    const a = this.atem;
    const me = 0;
    switch (name) {
      case 'program':
        await this._clearFtb(a, me);
        await a.changeProgramInput(clampInt(args.id, 0, 65535), me);
        break;
      case 'take': {
        // Same as Auto, but first puts the chosen source on Preview.
        const id = clampInt(args.id, 0, 65535);
        await this._clearFtb(a, me);
        if (this._meState(a).programInput === id) break; // already on air
        await a.changePreviewInput(id, me);
        await this._autoTransition(a, me);
        break;
      }
      case 'preview':
        await a.changePreviewInput(clampInt(args.id, 0, 65535), me);
        break;
      case 'cut':
        await this._clearFtb(a, me);
        await a.cut(me);
        break;
      case 'auto':
        await this._clearFtb(a, me);
        await this._autoTransition(a, me);
        break;
      case 'ftb':
        await a.fadeToBlack(me);
        break;
      case 'style':
        await a.setTransitionStyle({ nextStyle: clampInt(args.style, 0, 3) }, me);
        break;
      case 'rate': {
        const frames = clampInt(args.frames, 1, 250);
        const style = clampInt(args.style === undefined ? 0 : args.style, 0, 3);
        const fn = RATE_SETTERS[style];
        if (typeof a[fn] !== 'function') throw new Error('This library version cannot set the rate for that transition style');
        await a[fn]({ rate: frames }, me);
        // The ATEM keeps Fade to Black timing separately, so keep it matching.
        if (typeof a.setFadeToBlackRate === 'function') await a.setFadeToBlackRate(frames, me);
        break;
      }
      case 'dskOnAir':
        await a.setDownstreamKeyOnAir(!!args.onAir, clampInt(args.index, 0, 3));
        break;
      case 'dskAuto':
        await a.autoDownstreamKey(clampInt(args.index, 0, 3));
        break;
      case 'macro':
        await a.macroRun(clampInt(args.index, 0, 99));
        break;
      case 'audioGain': {
        const gain = Math.min(6, Math.max(-60, Number(args.gain)));
        if (!Number.isFinite(gain)) throw new Error('Expected a gain in dB');
        await a.setClassicAudioMixerInputProps(clampInt(args.id, 0, 65535), { gain });
        break;
      }
      case 'audioMix':
        // 0 = off (muted), 1 = on, 2 = audio-follow-video
        await a.setClassicAudioMixerInputProps(clampInt(args.id, 0, 65535), { mixOption: clampInt(args.mixOption, 0, 2) });
        break;
      default:
        throw new Error('Unknown ATEM command: ' + name);
    }
  }
}

module.exports = { AtemManager, STYLE_NAMES };

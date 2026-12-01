/**
 * Web Audio Engine for Spectral Lab
 * Manages AudioContext, Blob-loaded AudioWorkletNode, and all 3 audio sources:
 * 1. Internal Generator (Synth Pad/Arp, Percussion Loop, Pink Noise)
 * 2. Local Audio File Player (Play/Pause with resume offset, Loop)
 * 3. Live Microphone / Interface Input (echoCancellation/noiseSuppression/autoGainControl OFF)
 */

import { createWorkletBlobUrl } from '../dsp/worklet-loader.js';

export class SpectralAudioEngine {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.ctx = null;
    this.workletNode = null;
    this.inputGainNode = null;
    this.masterGainNode = null;
    this.isRunning = false;

    // Source state
    this.sourceType = 'internal'; // 'internal' | 'file' | 'mic'
    this.internalMode = 'synth'; // 'synth' | 'perc' | 'pink'
    this.inputGain = 1.0;
    this.micGain = 1.0;

    // Internal generator nodes/timers
    this.genGain = null;
    this.genTimer = null;
    this.genNodes = [];
    this.synthFilter = null;
    this.synthLfo = null;
    this.synthStep = 0;
    this.percStep = 0;
    this.pinkBuffer = null;
    this.noiseBuffer = null;

    // File player state
    this.fileBuffer = null;
    this.fileName = '';
    this.fileSourceNode = null;
    this.fileLoop = true;
    this.filePlaying = false;
    this.fileStartTime = 0;
    this.fileOffset = 0;

    // Mic state
    this.micStream = null;
    this.micSourceNode = null;
    this.micGainNode = null;

    // Pending initial DSP state
    this.lastState = null;
  }

  async start(initialState) {
    this.lastState = initialState;
    if (this.isRunning && this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('Web Audio API não é suportada neste navegador.');
    }

    if (!this.ctx) {
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      const blobUrl = createWorkletBlobUrl();
      try {
        await this.ctx.audioWorklet.addModule(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }

      this.inputGainNode = this.ctx.createGain();
      this.inputGainNode.gain.value = this.inputGain;

      this.workletNode = new AudioWorkletNode(this.ctx, 'spectral-lab-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        processorOptions: {
          initialConfig: initialState ? initialState.global : {},
        },
      });

      this.workletNode.port.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'spectrum' && this.callbacks.onSpectrum) {
          this.callbacks.onSpectrum(msg);
        } else if (msg.type === 'configured' && this.callbacks.onConfigured) {
          this.callbacks.onConfigured(msg);
        }
      };

      this.masterGainNode = this.ctx.createGain();
      this.masterGainNode.gain.value = 0.85;

      this.inputGainNode.connect(this.workletNode);
      this.workletNode.connect(this.masterGainNode);
      this.masterGainNode.connect(this.ctx.destination);

      if (initialState) {
        this.applyFullState(initialState);
      }
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    this.isRunning = true;
    await this.activateCurrentSource();
  }

  async stop() {
    this.isRunning = false;
    this.stopInternalGenerator();
    this.stopFileSource(true);
    this.stopMic();

    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
  }

  getSampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  // --- Worklet messaging ---

  configureStft(fftSize, overlap, windowType) {
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({
      type: 'configure',
      fftSize,
      overlap,
      windowType,
    });
  }

  setDryWet(value) {
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({
      type: 'dryWet',
      value,
    });
  }

  setChainOrder(order) {
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({
      type: 'chainOrder',
      order,
    });
  }

  setModuleParam(moduleId, key, value) {
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({
      type: 'param',
      moduleId,
      key,
      value,
    });
  }

  applyFullState(state) {
    this.lastState = state;
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({
      type: 'fullState',
      state,
    });
  }

  setInputGain(gain) {
    this.inputGain = Math.max(0, Math.min(2, gain));
    if (this.inputGainNode && this.ctx) {
      this.inputGainNode.gain.setTargetAtTime(this.inputGain, this.ctx.currentTime, 0.015);
    }
  }

  setMicGain(gain) {
    this.micGain = Math.max(0, Math.min(2.5, gain));
    if (this.micGainNode && this.ctx) {
      this.micGainNode.gain.setTargetAtTime(this.micGain, this.ctx.currentTime, 0.015);
    }
  }

  // --- Source switching ---

  async setSourceType(type) {
    if (!['internal', 'file', 'mic'].includes(type)) return;
    this.sourceType = type;
    if (!this.isRunning) return;
    await this.activateCurrentSource();
  }

  setInternalMode(mode) {
    if (!['synth', 'perc', 'pink'].includes(mode)) return;
    this.internalMode = mode;
    if (this.isRunning && this.sourceType === 'internal') {
      this.stopInternalGenerator();
      this.startInternalGenerator();
    }
  }

  async activateCurrentSource() {
    this.stopInternalGenerator();
    this.stopFileSource(false);
    this.stopMic();

    if (this.sourceType === 'internal') {
      this.startInternalGenerator();
    } else if (this.sourceType === 'file') {
      if (this.fileBuffer && this.filePlaying) {
        this.startFileSourceFromOffset();
      }
    } else if (this.sourceType === 'mic') {
      await this.startMic();
    }
  }

  // --- 1. Internal Generator ---

  ensureBuffers() {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;

    if (!this.pinkBuffer) {
      const length = sr * 4;
      const buf = this.ctx.createBuffer(2, length, sr);
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.065;
          b6 = white * 0.115926;
          data[i] = Math.max(-0.9, Math.min(0.9, pink));
        }
      }
      this.pinkBuffer = buf;
    }

    if (!this.noiseBuffer) {
      const length = sr * 1;
      const buf = this.ctx.createBuffer(1, length, sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
    }
  }

  startInternalGenerator() {
    if (!this.ctx || !this.inputGainNode) return;
    this.ensureBuffers();

    this.genGain = this.ctx.createGain();
    this.genGain.gain.value = 0.72;
    this.genGain.connect(this.inputGainNode);

    if (this.internalMode === 'pink') {
      const src = this.ctx.createBufferSource();
      src.buffer = this.pinkBuffer;
      src.loop = true;
      src.connect(this.genGain);
      src.start();
      this.genNodes.push(src);
    } else if (this.internalMode === 'synth') {
      this.startSynthPadArp();
    } else if (this.internalMode === 'perc') {
      this.startPercussionLoop();
    }
  }

  startSynthPadArp() {
    const ctx = this.ctx;

    // Master lowpass filter with slow LFO for evolving harmonic richness
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1850;
    filter.Q.value = 2.4;
    filter.connect(this.genGain);
    this.synthFilter = filter;

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = 0.16;
    lfoGain.gain.value = 1150;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();
    this.synthLfo = lfo;
    this.genNodes.push(lfo, lfoGain, filter);

    // Rich harmonic chord progression (Cm9 -> Abmaj7 -> Fm9 -> G7sus4)
    const chords = [
      [130.81, 196.0, 233.08, 293.66, 311.13], // Cm9
      [103.83, 155.56, 207.65, 246.94, 311.13], // Abmaj7
      [87.31, 130.81, 174.61, 207.65, 261.63], // Fm9
      [98.0, 146.83, 196.0, 261.63, 293.66], // G7sus4
    ];
    const arpOrder = [0, 2, 3, 4, 2, 1, 3, 4];

    this.synthStep = 0;
    const stepMs = 240;

    const triggerStep = () => {
      if (!this.isRunning || this.sourceType !== 'internal' || this.internalMode !== 'synth') {
        return;
      }
      const now = ctx.currentTime;
      const chordIdx = Math.floor(this.synthStep / 8) % chords.length;
      const stepInBar = this.synthStep % 8;
      const chord = chords[chordIdx];

      // Trigger lush warm saw pad on beat 0 of every bar
      if (stepInBar === 0) {
        chord.slice(0, 4).forEach((freq, idx) => {
          const oscA = ctx.createOscillator();
          const oscB = ctx.createOscillator();
          const noteGain = ctx.createGain();
          const pan = ctx.createStereoPanner();

          oscA.type = 'sawtooth';
          oscB.type = 'sawtooth';
          oscA.frequency.setValueAtTime(freq, now);
          oscB.frequency.setValueAtTime(freq * 1.0045, now); // subtle detune
          pan.pan.setValueAtTime((idx - 1.5) * 0.35, now);

          noteGain.gain.setValueAtTime(0.0001, now);
          noteGain.gain.linearRampToValueAtTime(0.075, now + 0.38);
          noteGain.gain.exponentialRampToValueAtTime(0.045, now + 1.6);
          noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.05);

          oscA.connect(noteGain);
          oscB.connect(noteGain);
          noteGain.connect(pan);
          pan.connect(filter);

          oscA.start(now);
          oscB.start(now);
          oscA.stop(now + 2.1);
          oscB.stop(now + 2.1);
        });
      }

      // Crisp upper sawtooth arpeggio pulse for melodic harmonics
      const arpFreq = chord[arpOrder[stepInBar]] * 2;
      const arpOsc = ctx.createOscillator();
      const arpGain = ctx.createGain();
      const arpPan = ctx.createStereoPanner();

      arpOsc.type = 'sawtooth';
      arpOsc.frequency.setValueAtTime(arpFreq, now);
      arpPan.pan.setValueAtTime(Math.sin(this.synthStep * 0.7) * 0.55, now);

      arpGain.gain.setValueAtTime(0.0001, now);
      arpGain.gain.linearRampToValueAtTime(0.085, now + 0.012);
      arpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

      arpOsc.connect(arpGain);
      arpGain.connect(arpPan);
      arpPan.connect(filter);

      arpOsc.start(now);
      arpOsc.stop(now + 0.24);

      this.synthStep++;
    };

    triggerStep();
    this.genTimer = window.setInterval(triggerStep, stepMs);
  }

  startPercussionLoop() {
    const ctx = this.ctx;
    this.percStep = 0;
    const stepMs = 122; // ~123 BPM 16th-note grid

    const triggerKick = (now, accent = 1) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155, now);
      osc.frequency.exponentialRampToValueAtTime(44, now + 0.09);

      gain.gain.setValueAtTime(0.65 * accent, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

      osc.connect(gain);
      gain.connect(this.genGain);
      osc.start(now);
      osc.stop(now + 0.25);
    };

    const triggerSnare = (now, accent = 1) => {
      // Filtered noise burst
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1950, now);
      bp.Q.value = 0.9;

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.42 * accent, now);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.genGain);
      noise.start(now);
      noise.stop(now + 0.15);

      // Tonal body
      const body = ctx.createOscillator();
      const bGain = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(210, now);
      body.frequency.exponentialRampToValueAtTime(125, now + 0.06);
      bGain.gain.setValueAtTime(0.28 * accent, now);
      bGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

      body.connect(bGain);
      bGain.connect(this.genGain);
      body.start(now);
      body.stop(now + 0.1);
    };

    const triggerHat = (now, open = false) => {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(7200, now);

      const gain = ctx.createGain();
      const dur = open ? 0.16 : 0.042;
      gain.gain.setValueAtTime(open ? 0.22 : 0.16, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      noise.connect(hp);
      hp.connect(gain);
      gain.connect(this.genGain);
      noise.start(now);
      noise.stop(now + dur + 0.01);
    };

    const triggerStep = () => {
      if (!this.isRunning || this.sourceType !== 'internal' || this.internalMode !== 'perc') {
        return;
      }
      const now = ctx.currentTime;
      const s = this.percStep % 16;

      if (s === 0 || s === 6 || s === 8 || s === 14) {
        triggerKick(now, s === 0 || s === 8 ? 1.0 : 0.78);
      }
      if (s === 4 || s === 12) {
        triggerSnare(now, 1.0);
      } else if (s === 15) {
        triggerSnare(now, 0.35);
      }
      if (s % 2 === 0) {
        triggerHat(now, s === 10);
      } else if (s === 3 || s === 11) {
        triggerHat(now, false);
      }

      this.percStep++;
    };

    triggerStep();
    this.genTimer = window.setInterval(triggerStep, stepMs);
  }

  stopInternalGenerator() {
    if (this.genTimer !== null) {
      window.clearInterval(this.genTimer);
      this.genTimer = null;
    }
    for (const node of this.genNodes) {
      try {
        if (typeof node.stop === 'function') node.stop();
      } catch {
        // already stopped
      }
      try {
        node.disconnect();
      } catch {
        // already disconnected
      }
    }
    this.genNodes = [];
    if (this.genGain) {
      try {
        this.genGain.disconnect();
      } catch {
        // ignore
      }
      this.genGain = null;
    }
  }

  // --- 2. Local File Player ---

  async loadAudioFile(file) {
    if (!file) return null;
    const arrayBuffer = await file.arrayBuffer();

    // Create a temporary or active context for decoding
    let decodeCtx = this.ctx;
    let tempCtx = null;
    if (!decodeCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      tempCtx = new AudioCtx();
      decodeCtx = tempCtx;
    }

    try {
      const audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
      this.stopFileSource(true);
      this.fileBuffer = audioBuffer;
      this.fileName = file.name;
      this.fileOffset = 0;
      this.filePlaying = false;

      return {
        name: file.name,
        duration: audioBuffer.duration,
        sampleRate: audioBuffer.sampleRate,
        channels: audioBuffer.numberOfChannels,
      };
    } finally {
      if (tempCtx) {
        try {
          await tempCtx.close();
        } catch {
          // ignore
        }
      }
    }
  }

  setFileLoop(loop) {
    this.fileLoop = Boolean(loop);
    if (this.fileSourceNode) {
      this.fileSourceNode.loop = this.fileLoop;
    }
  }

  toggleFilePlayback() {
    if (!this.fileBuffer || !this.ctx || !this.isRunning) return false;

    if (this.filePlaying) {
      // Pause and save current offset
      const elapsed = this.ctx.currentTime - this.fileStartTime;
      const dur = this.fileBuffer.duration;
      this.fileOffset = this.fileLoop ? (this.fileOffset + elapsed) % dur : Math.min(dur, this.fileOffset + elapsed);
      this.stopFileSource(false);
      this.filePlaying = false;
    } else {
      if (this.fileOffset >= this.fileBuffer.duration - 0.02) {
        this.fileOffset = 0;
      }
      this.filePlaying = true;
      if (this.sourceType === 'file') {
        this.startFileSourceFromOffset();
      }
    }
    return this.filePlaying;
  }

  startFileSourceFromOffset() {
    if (!this.ctx || !this.fileBuffer || !this.inputGainNode) return;
    this.stopFileSource(false);

    const src = this.ctx.createBufferSource();
    src.buffer = this.fileBuffer;
    src.loop = this.fileLoop;
    src.connect(this.inputGainNode);

    const offset = Math.max(0, Math.min(this.fileBuffer.duration, this.fileOffset));
    this.fileStartTime = this.ctx.currentTime;
    src.start(0, offset);

    src.onended = () => {
      if (this.fileSourceNode === src && !this.fileLoop) {
        this.filePlaying = false;
        this.fileOffset = 0;
        this.fileSourceNode = null;
        if (this.callbacks.onFileEnded) {
          this.callbacks.onFileEnded();
        }
      }
    };

    this.fileSourceNode = src;
  }

  stopFileSource(resetOffset = false) {
    if (this.fileSourceNode) {
      const node = this.fileSourceNode;
      this.fileSourceNode = null;
      node.onended = null;
      try {
        node.stop();
      } catch {
        // ignore
      }
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    if (resetOffset) {
      this.fileOffset = 0;
      this.filePlaying = false;
    }
  }

  getFilePlaybackPosition() {
    if (!this.fileBuffer) return { current: 0, duration: 0 };
    const dur = this.fileBuffer.duration;
    if (!this.filePlaying || !this.ctx || !this.fileSourceNode) {
      return { current: this.fileOffset, duration: dur };
    }
    const elapsed = this.ctx.currentTime - this.fileStartTime;
    const pos = this.fileLoop ? (this.fileOffset + elapsed) % dur : Math.min(dur, this.fileOffset + elapsed);
    return { current: pos, duration: dur };
  }

  // --- 3. Live Microphone / Audio Interface Input ---

  async startMic() {
    if (!this.ctx || !this.inputGainNode) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const err = new Error('Captura de áudio (getUserMedia) indisponível neste navegador.');
      if (this.callbacks.onMicError) this.callbacks.onMicError(err.message);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });

      // Check if user switched away while awaiting permission
      if (!this.isRunning || this.sourceType !== 'mic') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.micStream = stream;
      this.micSourceNode = this.ctx.createMediaStreamSource(stream);
      this.micGainNode = this.ctx.createGain();
      this.micGainNode.gain.value = this.micGain;

      this.micSourceNode.connect(this.micGainNode);
      this.micGainNode.connect(this.inputGainNode);

      if (this.callbacks.onMicReady) {
        const track = stream.getAudioTracks()[0];
        this.callbacks.onMicReady(track ? track.label || 'Microfone Ativo' : 'Microfone Ativo');
      }
    } catch (err) {
      const msg =
        err && err.name === 'NotAllowedError'
          ? 'Permissão de microfone negada. Libere o acesso no navegador para usar a entrada ao vivo.'
          : err && err.name === 'NotFoundError'
            ? 'Nenhum microfone ou interface de áudio foi encontrado.'
            : `Erro ao abrir entrada de áudio: ${err && err.message ? err.message : 'desconhecido'}`;
      if (this.callbacks.onMicError) this.callbacks.onMicError(msg);
    }
  }

  stopMic() {
    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.micSourceNode = null;
    }
    if (this.micGainNode) {
      try {
        this.micGainNode.disconnect();
      } catch {
        // ignore
      }
      this.micGainNode = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  }
}

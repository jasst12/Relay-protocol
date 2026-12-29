import { settingsStore } from '../store/profile';

/* Procedural audio: no asset files, no network. */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let sfxBus: GainNode | null = null;
let musicBus: GainNode | null = null;

function applyVolumes() {
  const s = settingsStore.get();
  if (sfxBus) sfxBus.gain.value = s.sfx;
  if (musicBus) musicBus.gain.value = s.music * 0.55;
}
settingsStore.subscribe(applyVolumes);

function ensure(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch {
      return null;
    }
    master = ctx.createGain();
    master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
    sfxBus = ctx.createGain();
    musicBus = ctx.createGain();
    sfxBus.connect(master);
    musicBus.connect(master);
    applyVolumes();
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

export function unlockAudio() {
  ensure();
}

interface ToneOpts {
  f: number;
  d?: number;
  type?: OscillatorType;
  v?: number;
  slide?: number;
  at?: number;
  attack?: number;
}
function tone({ f, d = 0.1, type = 'sine', v = 0.2, slide, at = 0, attack = 0.005 }: ToneOpts) {
  const c = ensure();
  if (!c || !sfxBus || settingsStore.get().sfx <= 0) return;
  const t0 = c.currentTime + at;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, slide), t0 + d);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(v, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
  o.connect(g).connect(sfxBus);
  o.start(t0);
  o.stop(t0 + d + 0.05);
}

function noise(d = 0.15, v = 0.15, hp = 1200, at = 0) {
  const c = ensure();
  if (!c || !sfxBus || settingsStore.get().sfx <= 0) return;
  const t0 = c.currentTime + at;
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * d), c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = 'highpass';
  f.frequency.value = hp;
  const g = c.createGain();
  g.gain.value = v;
  src.connect(f).connect(g).connect(sfxBus);
  src.start(t0);
}

function vibrate(p: number | number[]) {
  if (settingsStore.get().vibration && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate(p);
    } catch {
      /* ignore */
    }
  }
}

const PAD_FREQ = [329.6, 392, 440, 523.3];

export const sfx = {
  click() {
    tone({ f: 880, d: 0.05, type: 'square', v: 0.06 });
    noise(0.03, 0.05, 3000);
    vibrate(8);
  },
  key() {
    tone({ f: 520, d: 0.06, type: 'triangle', v: 0.12 });
    vibrate(6);
  },
  toggle() {
    tone({ f: 200, d: 0.05, type: 'square', v: 0.09 });
    tone({ f: 340, d: 0.07, type: 'square', v: 0.07, at: 0.04 });
    noise(0.04, 0.06, 2500, 0.02);
    vibrate(10);
  },
  snip() {
    noise(0.1, 0.22, 2500);
    tone({ f: 1800, d: 0.06, type: 'sawtooth', v: 0.06, slide: 600 });
    vibrate(20);
  },
  pad(i: number) {
    tone({ f: PAD_FREQ[i % 4], d: 0.28, type: 'triangle', v: 0.17 });
  },
  ok() {
    tone({ f: 660, d: 0.1, type: 'sine', v: 0.15 });
    tone({ f: 990, d: 0.16, type: 'sine', v: 0.14, at: 0.08 });
  },
  solved() {
    [523, 659, 784, 1047].forEach((f, i) => tone({ f, d: 0.22, type: 'triangle', v: 0.14, at: i * 0.07 }));
    vibrate([20, 30, 40]);
  },
  stage() {
    [392, 523, 659, 784, 1047].forEach((f, i) => tone({ f, d: 0.3, type: 'sawtooth', v: 0.07, at: i * 0.09 }));
  },
  error() {
    tone({ f: 150, d: 0.35, type: 'sawtooth', v: 0.22, slide: 70 });
    tone({ f: 110, d: 0.4, type: 'square', v: 0.12, slide: 55 });
    noise(0.25, 0.14, 300);
    vibrate([120, 60, 120]);
  },
  tick() {
    tone({ f: 1400, d: 0.03, type: 'square', v: 0.035 });
  },
  tickUrgent() {
    tone({ f: 1900, d: 0.07, type: 'square', v: 0.12 });
    tone({ f: 950, d: 0.07, type: 'square', v: 0.06, at: 0.01 });
    vibrate(15);
  },
  beep(f = 880) {
    tone({ f, d: 0.12, type: 'square', v: 0.1 });
  },
  countdown() {
    tone({ f: 660, d: 0.15, type: 'square', v: 0.12 });
  },
  go() {
    tone({ f: 1320, d: 0.4, type: 'square', v: 0.14 });
  },
  join() {
    tone({ f: 440, d: 0.12, type: 'sine', v: 0.15 });
    tone({ f: 660, d: 0.2, type: 'sine', v: 0.15, at: 0.1 });
  },
  leave() {
    tone({ f: 660, d: 0.12, type: 'sine', v: 0.15 });
    tone({ f: 330, d: 0.25, type: 'sine', v: 0.15, at: 0.1 });
  },
  win() {
    [392, 523, 659, 784, 1047, 1319].forEach((f, i) => tone({ f, d: 0.5, type: 'triangle', v: 0.16, at: i * 0.12 }));
    [196, 262].forEach((f) => tone({ f, d: 1.4, type: 'sine', v: 0.18, at: 0.5 }));
    vibrate([60, 40, 60, 40, 200]);
  },
  lose() {
    tone({ f: 220, d: 1.4, type: 'sawtooth', v: 0.2, slide: 40 });
    tone({ f: 165, d: 1.6, type: 'square', v: 0.1, slide: 30 });
    noise(0.9, 0.2, 200);
    vibrate([300, 100, 300]);
  },
  boom() {
    noise(1.2, 0.35, 80);
    tone({ f: 90, d: 1.0, type: 'sawtooth', v: 0.3, slide: 25 });
  },
};

/* ---------------- ambient music ---------------- */
const SCALE = [110, 130.8, 146.8, 164.8, 196, 220, 261.6, 293.7, 329.6, 392];
let musicOn = false;
let musicNodes: { stop: () => void } | null = null;
let intensity = 0;
let noteTimer: number | undefined;
let pulseTimer: number | undefined;

export const music = {
  start() {
    if (musicOn) return;
    const c = ensure();
    if (!c || !musicBus) return;
    musicOn = true;
    const filt = c.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 380;
    filt.Q.value = 4;
    const droneGain = c.createGain();
    droneGain.gain.value = 0.22;
    const oscs = [55, 55.25, 82.4].map((f, i) => {
      const o = c.createOscillator();
      o.type = i === 2 ? 'sine' : 'sawtooth';
      o.frequency.value = f;
      o.connect(filt);
      o.start();
      return o;
    });
    const lfo = c.createOscillator();
    const lfoGain = c.createGain();
    lfo.frequency.value = 0.07;
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain).connect(filt.frequency);
    lfo.start();
    filt.connect(droneGain).connect(musicBus);

    const note = () => {
      if (!musicOn || !ctx || !musicBus) return;
      const t0 = ctx.currentTime;
      const f = SCALE[Math.floor(Math.random() * SCALE.length)] * (Math.random() < 0.3 ? 2 : 1);
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.16, t0 + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 3.6);
      o.connect(g).connect(musicBus);
      o.start(t0);
      o.stop(t0 + 3.7);
      noteTimer = window.setTimeout(note, 2200 + Math.random() * 3800 - intensity * 1800);
    };
    note();

    const pulse = () => {
      if (!musicOn || !ctx || !musicBus) return;
      if (intensity > 0.05) {
        const t0 = ctx.currentTime;
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(70, t0);
        o.frequency.exponentialRampToValueAtTime(38, t0 + 0.16);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.35 * intensity + 0.05, t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
        o.connect(g).connect(musicBus);
        o.start(t0);
        o.stop(t0 + 0.25);
      }
      pulseTimer = window.setTimeout(pulse, 1100 - intensity * 500);
    };
    pulse();

    musicNodes = {
      stop() {
        oscs.forEach((o) => o.stop());
        lfo.stop();
        droneGain.disconnect();
      },
    };
  },
  stop() {
    musicOn = false;
    window.clearTimeout(noteTimer);
    window.clearTimeout(pulseTimer);
    musicNodes?.stop();
    musicNodes = null;
  },
  /** 0 (calm) .. 1 (critical) */
  setIntensity(v: number) {
    intensity = Math.max(0, Math.min(1, v));
  },
};

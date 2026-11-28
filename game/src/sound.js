// Skyfall Blocks — generated sound effects, no audio files. Every sound is built
// from oscillators and noise buffers when it plays; the AudioContext is created on
// the first gesture because browsers refuse to start one before that.

let ctx = null;
let master = null;

/** Browsers only allow audio after a gesture; input.js calls this on the first one. */
export function unlockAudio() {
  if (!ctx) {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    try {
      ctx = new AudioCtor();
    } catch (err) {
      ctx = null;
      return;
    }
    master = ctx.createGain();
    master.gain.value = 0.32;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}

function ready() {
  return ctx && master && ctx.state === 'running';
}

function tone({ type = 'sine', from = 440, to = from, dur = 0.18, gain = 0.25, delay = 0, bend = null }) {
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
  if (bend) osc.detune.linearRampToValueAtTime(bend, t0 + dur);

  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + Math.min(0.02, dur * 0.25));
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

  osc.connect(amp);
  amp.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noise({ dur = 0.15, gain = 0.2, lowpass = 1800, highpass = 120, sweep = 0, delay = 0 }) {
  const t0 = ctx.currentTime + delay;
  const frames = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < frames; i++) {
    // Fade the raw noise out so the burst ends cleanly.
    data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / frames, 2.2);
  }

  const src = ctx.createBufferSource();
  src.buffer = buffer;

  const band = ctx.createBiquadFilter();
  band.type = 'lowpass';
  band.frequency.setValueAtTime(lowpass + sweep, t0);
  band.frequency.exponentialRampToValueAtTime(Math.max(60, lowpass), t0 + dur);

  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = highpass;

  const amp = ctx.createGain();
  amp.gain.setValueAtTime(gain, t0);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

  src.connect(band);
  band.connect(hp);
  hp.connect(amp);
  amp.connect(master);
  src.start(t0);
  src.stop(t0 + dur + 0.02);
}

/** The four game sounds: break, place, gravity flip, fall damage. */
export function play(name) {
  if (!ready()) return;
  switch (name) {
    case 'mine':
      // A gritty crunch with a short low thud under it.
      noise({ dur: 0.16, gain: 0.30, lowpass: 2600, highpass: 180, sweep: 1600 });
      tone({ type: 'triangle', from: 190, to: 70, dur: 0.13, gain: 0.18 });
      break;

    case 'place':
      // A tighter, brighter tap: the block lands and settles.
      noise({ dur: 0.07, gain: 0.20, lowpass: 1400, highpass: 320 });
      tone({ type: 'square', from: 320, to: 150, dur: 0.10, gain: 0.13 });
      tone({ type: 'sine', from: 90, to: 60, dur: 0.14, gain: 0.16, delay: 0.01 });
      break;

    case 'flip': {
      // Gravity inverts: a rising sweep, a shimmer, and a sub-bass drop.
      tone({ type: 'sine', from: 140, to: 720, dur: 0.55, gain: 0.16 });
      tone({ type: 'triangle', from: 210, to: 980, dur: 0.7, gain: 0.07, delay: 0.03 });
      noise({ dur: 0.5, gain: 0.10, lowpass: 5200, highpass: 900, sweep: -3000, delay: 0.05 });
      tone({ type: 'sine', from: 90, to: 42, dur: 0.8, gain: 0.20, delay: 0.18 });
      break;
    }

    case 'damage':
      // A dull impact and a descending groan.
      noise({ dur: 0.28, gain: 0.32, lowpass: 700, highpass: 60 });
      tone({ type: 'sawtooth', from: 130, to: 48, dur: 0.4, gain: 0.15 });
      tone({ type: 'square', from: 72, to: 40, dur: 0.3, gain: 0.10, delay: 0.02 });
      break;

    default:
      break;
  }
}

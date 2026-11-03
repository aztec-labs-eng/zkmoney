import { writeFile } from "node:fs/promises"

const SR = 48000
const TWO_PI = Math.PI * 2
const midi = (m) => 440 * 2 ** ((m - 69) / 12)

// Deterministic noise — same seed, same hats/snares every render.
const mulberry32 = (seed) => () => {
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// Cmaj7 → Am7 → Fmaj7 → G7, one bar each — the cozy ii-less lofi loop.
const PROG = [
  { bass: 36, chord: [60, 64, 67, 71] }, // Cmaj7
  { bass: 45, chord: [57, 60, 64, 67] }, // Am7
  { bass: 41, chord: [53, 57, 60, 64] }, // Fmaj7
  { bass: 43, chord: [55, 59, 62, 65] }, // G7
]
const KICKS = [
  [
    [0, 1],
    [5, 1],
  ],
  [
    [0, 1],
    [5, 0.8],
    [7, 0.6],
  ],
] // [eighth index, velocity] — boom-bap: beat 1 + the "and" of 3
const BASS = [
  [
    [0, 0],
    [5, 0],
  ],
  [
    [0, 0],
    [5, 7],
  ],
] // [eighth index, semitone offset] — lazy root, occasional fifth
const COMPS = [3, 5] // second chord hit alternates per bar

// Rhodes-ish key: soft attack, long decay, tremolo + tape warble.
function ep(buf, start, freq, { dur = 1.5, vol = 0.16 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.min(1, t / 0.008) * Math.exp(-t * 1.9)
    const trem = 1 + 0.11 * Math.sin(TWO_PI * 4.4 * t)
    const wob = 1 + 0.0016 * Math.sin(TWO_PI * 0.45 * (start + t))
    const s =
      Math.sin(TWO_PI * freq * wob * t) +
      0.3 * Math.sin(TWO_PI * freq * 2 * wob * t) +
      0.07 * Math.sin(TWO_PI * freq * 4 * wob * t)
    buf[i0 + i] += s * env * trem * vol
  }
}

// Round boom-bap kick — deeper, slower than a house kick.
function kick(buf, start, { vol = 0.7 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(0.22 * SR))
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const f = t < 0.04 ? 110 - 62 * (t / 0.04) : 48
    phase += (TWO_PI * f) / SR
    buf[i0 + i] += Math.sin(phase) * Math.exp(-t * 14) * vol
  }
}

// Dull hat — lofi hats sit lowpassed and quiet.
function hat(buf, start, rnd, { vol = 0.08, open = false } = {}) {
  const dur = open ? 0.13 : 0.035
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  let prev = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const nz = rnd() * 2 - 1
    const s = (nz - prev) * 0.32 + nz * 0.04
    prev = nz
    buf[i0 + i] += s * Math.exp(-t * (open ? 18 : 55)) * vol
  }
}

// Dusty snare — more body, softer hiss.
function snare(buf, start, rnd, { vol = 0.26 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(0.16 * SR))
  let prev = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const nz = rnd() * 2 - 1
    const hiss = (nz - prev) * 0.3 + nz * 0.1
    prev = nz
    buf[i0 + i] += (hiss * 0.55 + 0.5 * Math.sin(TWO_PI * 168 * t)) * Math.exp(-t * 16) * vol
  }
}

// Continuous vinyl crackle: faint hiss + sparse pops across the whole track.
function crackle(buf, rnd) {
  for (let i = 0; i < buf.length; i++) {
    buf[i] += (rnd() * 2 - 1) * 0.011
    if (rnd() < 0.00012) {
      const amp = 0.04 + rnd() * 0.09
      const n = Math.min(buf.length - i, 400)
      for (let j = 0; j < n; j++) buf[i + j] += (rnd() * 2 - 1) * amp * Math.exp(-j / 40)
    }
  }
}

/**
 * Synthesizes a chill lofi loop — no assets, fully deterministic. Boom-bap
 * kick with triplet swing, dusty snare on 2 & 4, quiet swung hats, vinyl
 * crackle, a lazy sub bass, and strummed Rhodes seventh chords with tape
 * warble over Cmaj7–Am7–Fmaj7–G7 at 76 BPM. Output is mono 48 kHz 16-bit.
 */
export async function synthMusic({ duration, out, bpm = 76, seed = 7 }) {
  const len = Math.ceil(duration * SR) + SR
  const mel = new Float32Array(len) // keys + bass
  const dr = new Float32Array(len) // drums + crackle
  const rnd = mulberry32(seed)
  const beat = 60 / bpm
  const bar = beat * 4
  const sw = beat / 6 // triplet swing: offbeat eighths fall at 2/3
  const e8 = (t0, e) => t0 + (e * beat) / 2 + (e % 2 ? sw : 0)
  const jit = () => (rnd() - 0.5) * 0.009 // humanize
  const bars = Math.ceil((duration + 0.5) / bar)

  for (let b = 0; b < bars; b++) {
    const { bass, chord } = PROG[b % PROG.length]
    const t0 = b * bar

    for (const [e, vel] of KICKS[b % KICKS.length]) {
      kick(dr, e8(t0, e) + jit(), { vol: 0.7 * vel })
    }
    for (const [e, off] of BASS[b % BASS.length]) {
      ep(dr, e8(t0, e) + jit(), midi(bass + off), { dur: 0.6, vol: 0.3 })
    }
    snare(dr, t0 + beat + jit(), rnd)
    snare(dr, t0 + beat * 3 + jit(), rnd)

    // Hats: swung eighths, soft; occasional open hat on the "and" of 4.
    for (let e = 0; e < 8; e++) {
      hat(dr, e8(t0, e) + jit(), rnd, { vol: e % 2 ? 0.07 : 0.045, open: e === 7 && b % 2 === 1 })
    }

    // Strummed chord on beat 1, lazy comping hit mid-bar.
    for (const [e, vol] of [
      [0, 0.15],
      [COMPS[b % COMPS.length], 0.1],
    ]) {
      const tc = e8(t0, e) + jit()
      chord.forEach((n, j) => ep(mel, tc + j * 0.032, midi(n), { vol }))
    }

    // A quiet noodle every phrase-final bar — chord tones an octave up.
    if (b % 4 === 3) {
      ep(mel, e8(t0, 6) + jit(), midi(chord[2] + 12), { dur: 0.7, vol: 0.09 })
      ep(mel, e8(t0, 7) + jit(), midi(chord[3] + 12), { dur: 0.9, vol: 0.08 })
    }
  }

  crackle(dr, rnd)

  // Warm everything down: gentle one-pole on drums, heavier on keys+bass.
  const buf = new Float32Array(len)
  let lpM = 0
  let lpD = 0
  for (let i = 0; i < len; i++) {
    lpM += (mel[i] - lpM) * 0.16
    lpD += (dr[i] - lpD) * 0.55
    buf[i] = lpM + lpD
  }

  // Normalize to a fixed headroom so mixes are predictable across durations.
  let peak = 0
  for (const s of buf) peak = Math.max(peak, Math.abs(s))
  const gain = peak > 0 ? 0.85 / peak : 0

  const pcm = Buffer.alloc(44 + buf.length * 2)
  pcm.write("RIFF", 0)
  pcm.writeUInt32LE(36 + buf.length * 2, 4)
  pcm.write("WAVE", 8)
  pcm.write("fmt ", 12)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20) // PCM
  pcm.writeUInt16LE(1, 22) // mono
  pcm.writeUInt32LE(SR, 24)
  pcm.writeUInt32LE(SR * 2, 28)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write("data", 36)
  pcm.writeUInt32LE(buf.length * 2, 40)
  for (let i = 0; i < buf.length; i++) {
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(buf[i] * gain * 32767))), 44 + i * 2)
  }
  await writeFile(out, pcm)
  return out
}

import { writeFile } from "node:fs/promises"

const SR = 48000
const TWO_PI = Math.PI * 2
const midi = (m) => 440 * 2 ** ((m - 69) / 12)

const mulberry32 = (seed) => () => {
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// Soft pad voice: slow attack, long tail, a little detune shimmer.
function pad(buf, start, freq, { dur = 4, vol = 0.05, attack = 1.4 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.min(1, t / attack) * Math.min(1, (dur - t) / 1.6)
    const s =
      Math.sin(TWO_PI * freq * t) * 0.7 +
      Math.sin(TWO_PI * freq * 1.003 * t) * 0.3 +
      0.06 * Math.sin(TWO_PI * freq * 2 * t)
    buf[i0 + i] += s * env * vol
  }
}

// A short UI-like click: high sine chirp with a snappy decay.
function click(buf, at, { freq = 2600, vol = 0.05, dur = 0.018 } = {}) {
  const i0 = Math.floor(at * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const f = freq * Math.exp(-t * 60)
    buf[i0 + i] += Math.sin(TWO_PI * f * t) * Math.exp(-t * 260) * vol
  }
}

// Warm landing impact: low sine boom + a breath of noise.
function impact(buf, at, rnd) {
  const i0 = Math.floor(at * SR)
  const n = Math.min(buf.length - i0, Math.floor(1.4 * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const boom =
      (Math.sin(TWO_PI * 64 * t) + 0.5 * Math.sin(TWO_PI * 128 * t)) *
      Math.exp(-t * 3.4) *
      Math.min(1, t / 0.012)
    const swell = (rnd() * 2 - 1) * Math.exp(-t * 7) * 0.35
    buf[i0 + i] += boom * 0.42 + swell * Math.min(1, t / 0.06) * 0.35
  }
}

// A bell for the reveal and end card: sine + octave, glassy decay.
function bell(buf, at, { freq = 1318, vol = 0.08, dur = 1.5 } = {}) {
  const i0 = Math.floor(at * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    buf[i0 + i] +=
      (Math.sin(TWO_PI * freq * t) + 0.35 * Math.sin(TWO_PI * freq * 2 * t)) *
      Math.exp(-t * 3) *
      Math.min(1, t / 0.006) *
      vol
  }
}

/**
 * Restrained electronic bed for the 15s 500-tags film: a soft minor pad that
 * breathes through the whole piece, quiet rhythmic clicks while the counter
 * runs, one warm impact as it lands on 500, and a small bell at the reveal
 * and the end card. Deterministic — same seed, same track.
 */
export async function synthAudio({ duration = 15, out, seed = 11 }) {
  const len = Math.ceil(duration * SR)
  const buf = new Float32Array(len)
  const rnd = mulberry32(seed)

  // Pad: Am(add9) — A2 E3 B3 C4 — quiet, warm, always on.
  for (const note of [45, 52, 59, 60]) {
    pad(buf, 0, midi(note), { dur: 15.4, vol: 0.045, attack: 1.6 })
  }
  // A slight lift from the landing onward.
  for (const note of [57, 64]) {
    pad(buf, 4.0, midi(note), { dur: 9, vol: 0.028, attack: 1.8 })
  }

  // Rhythmic clicks while the counter runs: 150bpm eighths, thinning near the
  // landing so the impact reads.
  const eighth = 60 / 150 / 2
  for (let i = 0; i * eighth < 3.7; i++) {
    const at = 0.35 + i * eighth
    if (at > 3.0 && i % 2) continue // ease off into the landing
    click(buf, at, { vol: i % 4 === 0 ? 0.055 : 0.035, freq: i % 2 ? 2300 : 2900 })
  }
  // Sparse ticks under the end card keep the pulse alive.
  for (const at of [11.2, 11.6, 12.0, 12.4]) click(buf, at, { vol: 0.02, freq: 2400 })

  impact(buf, 4.02, rnd)
  bell(buf, 8.35, { freq: 1046, vol: 0.06 }) // the empty tag reveals
  bell(buf, 11.15, { freq: 1318, vol: 0.07 }) // end card lands

  // Gentle low-pass + normalize to headroom.
  let lp = 0
  for (let i = 0; i < len; i++) {
    lp += (buf[i] - lp) * 0.4
    buf[i] = lp
  }
  let peak = 0
  for (const s of buf) peak = Math.max(peak, Math.abs(s))
  const gain = peak > 0 ? 0.8 / peak : 0

  const pcm = Buffer.alloc(44 + len * 2)
  pcm.write("RIFF", 0)
  pcm.writeUInt32LE(36 + len * 2, 4)
  pcm.write("WAVE", 8)
  pcm.write("fmt ", 12)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(SR, 24)
  pcm.writeUInt32LE(SR * 2, 28)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write("data", 36)
  pcm.writeUInt32LE(len * 2, 40)
  for (let i = 0; i < len; i++) {
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(buf[i] * gain * 32767))), 44 + i * 2)
  }
  await writeFile(out, pcm)
  return out
}

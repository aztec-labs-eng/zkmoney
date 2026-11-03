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

// Taunting square-ish lead — soft additive timbre, fast pluck. Kept mellow:
// only the first three partials, gently weighted, so it doesn't squeak.
function lead(buf, start, freq, { dur = 0.14, vol = 0.16 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.min(1, t / 0.003) * Math.exp(-t * 14)
    const s =
      Math.sin(TWO_PI * freq * t) +
      0.3 * Math.sin(TWO_PI * freq * 2 * t) +
      0.1 * Math.sin(TWO_PI * freq * 3 * t) +
      0.18 * Math.sin(TWO_PI * freq * 1.005 * t)
    buf[i0 + i] += s * env * vol
  }
}

// Relentless 8th-note sub bass — sine + a little octave.
function bass(buf, start, freq, { dur = 0.16, vol = 0.36 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.min(1, t / 0.004) * Math.exp(-t * 11)
    buf[i0 + i] += (Math.sin(TWO_PI * freq * t) + 0.35 * Math.sin(TWO_PI * freq * 2 * t)) * env * vol
  }
}

// Comic orchestral hit — pitched thump down to ~55 Hz with a noise skirt.
function timp(buf, start, rnd, { vol = 0.5 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(0.45 * SR))
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const f = 95 - 40 * (t / 0.45)
    phase += (TWO_PI * f) / SR
    buf[i0 + i] += (Math.sin(phase) + (rnd() * 2 - 1) * 0.3) * Math.exp(-t * 9) * vol
  }
}

// Tight snappy kick.
function kick(buf, start, { vol = 0.8 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(0.13 * SR))
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const f = t < 0.035 ? 160 - 112 * (t / 0.035) : 48
    phase += (TWO_PI * f) / SR
    buf[i0 + i] += Math.sin(phase) * Math.exp(-t * 20) * vol
  }
}

// Crisp snare — bright noise over a 190 Hz snap; doubles as a clap with a
// short pre-echo when `clap` is set.
function snare(buf, start, rnd, { vol = 0.3, clap = false } = {}) {
  if (clap) snare(buf, start - 0.012, rnd, { vol: vol * 0.6 })
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(0.12 * SR))
  let prev = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const nz = rnd() * 2 - 1
    const hiss = (nz - prev) * 0.7
    prev = nz
    buf[i0 + i] += (hiss * 0.75 + 0.4 * Math.sin(TWO_PI * 190 * t)) * Math.exp(-t * 22) * vol
  }
}

function hat(buf, start, rnd, { vol = 0.09, open = false } = {}) {
  const dur = open ? 0.16 : 0.03
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  let prev = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const nz = rnd() * 2 - 1
    const s = (nz - prev) * 0.32 + nz * 0.05
    prev = nz
    buf[i0 + i] += s * Math.exp(-t * (open ? 12 : 60)) * vol
  }
}

// Coin clink — bright metallic ping, short and quiet.
function clink(buf, start, { vol = 0.16 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(0.09 * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.exp(-t * 45)
    buf[i0 + i] +=
      (Math.sin(TWO_PI * 2200 * t) * 0.6 +
        Math.sin(TWO_PI * 3300 * t) * 0.3 +
        Math.sin(TWO_PI * 1500 * t) * 0.35) *
      env *
      vol
  }
}

// UI accent blips baked into the arrangement — pitch-dropping sine pops.
function bip(buf, start, { f0 = 950, f1 = 420, dur = 0.07, vol = 0.35 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    phase += (TWO_PI * (f0 + (f1 - f0) * (t / dur))) / SR
    buf[i0 + i] += Math.sin(phase) * Math.exp(-t * 30) * vol
  }
}

function crash(buf, start, rnd, { vol = 0.22 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(0.8 * SR))
  let prev = 0
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const nz = rnd() * 2 - 1
    const s = (nz - prev) * 0.5
    prev = nz
    buf[i0 + i] += s * Math.exp(-t * 5) * vol
  }
}

// D minor funk. 16th-note indices within each bar.
const KICK_S = [0, 6, 10]
// Driving ostinato: relentless 8ths on D2, dipping down and climbing back —
// tense comic urgency, not a copy of anyone's line.
const BASS_A = [38, 38, 38, 38, 38, 36, 34, 36]
const BASS_B = [38, 38, 41, 38, 45, 38, 41, 43]
// [16th, midi, dur] — sing-songy repeated-note taunt, stepwise descents,
// an octave down so it reads cheeky rather than shrill.
const HOOK_A = [
  [0, 69],
  [2, 69],
  [4, 69],
  [6, 67],
  [8, 65],
  [12, 64],
]
const HOOK_B = [
  [0, 69],
  [2, 69],
  [4, 67],
  [6, 65],
  [8, 69],
  [10, 67],
  [12, 64, 0.3],
]
const HOOK_C = [
  [0, 72],
  [2, 69],
  [4, 67],
  [6, 65],
  [8, 69],
  [10, 72],
  [12, 69, 0.3],
]
const STAB = [62, 65, 69, 72] // Dm7

/**
 * Original ~9s "we're back" sting — early-2000s hip-hop energy at 110 BPM.
 * Bouncy syncopated kick, crisp clap-snare on 2 & 4, swung hats, a funky
 * syncopated sub bass, and a quirky detuned-lead hook in D minor. A 16th
 * snare fill pickups into the midpoint; the groove stops dead on a final
 * Dm7 stab + kick + crash for the logo reveal. `pops`/`impact` are baked-in
 * UI accent blips so animation beats land on the music. Mono 48 kHz 16-bit.
 */
export async function synthSting({ duration, out, bpm = 110, seed = 11, pops = [], impact = -1, clinks = [] }) {
  const len = Math.ceil(duration * SR) + SR
  const buf = new Float32Array(len)
  const rnd = mulberry32(seed)
  const beat = 60 / bpm
  const barLen = beat * 4
  const s16 = (bar, s) => bar * barLen + (s * beat) / 4 + (s % 4 === 2 ? beat / 6 : 0)
  const jit = () => (rnd() - 0.5) * 0.008
  // Hard-stop accent lands on the last full downbeat before the fade.
  const accentBar = Math.max(4, Math.floor((duration - 0.45) / barLen))
  const accentT = accentBar * barLen
  const HOOKS = [HOOK_A, HOOK_B, [], HOOK_C]

  for (let b = 0; b < accentBar; b++) {
    for (const s of KICK_S) kick(buf, s16(b, s) + jit())
    snare(buf, s16(b, 4) + jit(), rnd, { clap: true })
    snare(buf, s16(b, 12) + jit(), rnd, { clap: true })
    if (b % 2 === 1) snare(buf, s16(b, 15) + jit(), rnd, { vol: 0.12 }) // ghost
    for (let s = 0; s < 16; s += 2) {
      hat(buf, s16(b, s) + jit(), rnd, { vol: s % 4 === 0 ? 0.075 : 0.05, open: s === 14 })
    }
    const bassLine = b % 2 === 0 ? BASS_A : BASS_B
    bassLine.forEach((m, e) => bass(buf, s16(b, e * 2) + jit(), midi(m)))
    for (const [s, m, d] of HOOKS[b % 4]) {
      lead(buf, s16(b, s) + jit(), midi(m), { dur: d ?? 0.14 })
    }
    if (b % 2 === 1) timp(buf, s16(b, 0), rnd, { vol: 0.32 }) // comic stab on the downbeat
    // Pickup: four rising 16th snares into every second bar of a phrase.
    if (b % 4 === 1 && b + 1 < accentBar) {
      for (let i = 0; i < 4; i++) {
        snare(buf, s16(b, 12 + i) + jit(), rnd, { vol: 0.1 + i * 0.07 })
      }
    }
  }

  // Final accent — everything hits the stab, then silence.
  for (const m of STAB) lead(buf, accentT, midi(m), { dur: 0.5, vol: 0.22 })
  kick(buf, accentT, { vol: 0.9 })
  crash(buf, accentT, rnd)
  bass(buf, accentT, midi(38), { dur: 0.6, vol: 0.45 })

  for (const t of pops) bip(buf, t)
  for (const t of clinks) clink(buf, t)
  if (impact >= 0) bip(buf, impact, { f0: 500, f1: 160, dur: 0.09, vol: 0.45 })

  let peak = 0
  for (const s of buf) peak = Math.max(peak, Math.abs(s))
  const gain = peak > 0 ? 0.85 / peak : 0

  const pcm = Buffer.alloc(44 + buf.length * 2)
  pcm.write("RIFF", 0)
  pcm.writeUInt32LE(36 + buf.length * 2, 4)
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
  pcm.writeUInt32LE(buf.length * 2, 40)
  for (let i = 0; i < buf.length; i++) {
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(buf[i] * gain * 32767))), 44 + i * 2)
  }
  await writeFile(out, pcm)
  return out
}

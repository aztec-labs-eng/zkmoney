import { writeFile } from "node:fs/promises"

const SR = 48000
const TWO_PI = Math.PI * 2
const midi = (m) => 440 * 2 ** ((m - 69) / 12)

function pad(buf, start, freq, { dur = 4, vol = 0.05, attack = 1.4, release = 1.6 } = {}) {
  const i0 = Math.floor(start * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.min(1, t / attack) * Math.min(1, (dur - t) / release)
    const s =
      Math.sin(TWO_PI * freq * t) * 0.7 +
      Math.sin(TWO_PI * freq * 1.003 * t) * 0.3 +
      0.06 * Math.sin(TWO_PI * freq * 2 * t)
    buf[i0 + i] += s * env * vol
  }
}

function click(buf, at, { freq = 2600, vol = 0.05, dur = 0.018 } = {}) {
  const i0 = Math.floor(at * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const f = freq * Math.exp(-t * 60)
    buf[i0 + i] += Math.sin(TWO_PI * f * t) * Math.exp(-t * 260) * vol
  }
}

// Warm low note: soft sine with a slow attack, not a hit.
function warm(buf, at, { freq = 55, vol = 0.4, dur = 2.2 } = {}) {
  const i0 = Math.floor(at * SR)
  const n = Math.min(buf.length - i0, Math.floor(dur * SR))
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const env = Math.min(1, t / 0.08) * Math.exp(-t * 1.6)
    buf[i0 + i] += (Math.sin(TWO_PI * freq * t) + 0.4 * Math.sin(TWO_PI * freq * 2 * t)) * env * vol
  }
}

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
 * Restrained bed for the 12s "Private by default." ident: one soft pad that
 * swells and resolves, a few quiet ticks on the card/pill/tick transitions,
 * a glassy bell on the arriving transfer, and one warm low note as the eye
 * closes and "private" lands. Deterministic.
 */
export async function synthAudio({ duration = 12, out }) {
  const len = Math.ceil(duration * SR)
  const buf = new Float32Array(len)

  // Pad: Fmaj9 voicing — F2 C3 E3 G3 A3 — fades in, holds, fades to the loop point.
  for (const note of [41, 48, 52, 55, 57]) {
    pad(buf, 0, midi(note), { dur: 12, vol: 0.04, attack: 1.8, release: 1.4 })
  }
  // lift as the view closes
  for (const note of [60, 64]) pad(buf, 6.3, midi(note), { dur: 5.4, vol: 0.022, attack: 1.4, release: 1.2 })

  click(buf, 3.05, { vol: 0.04, freq: 2400 }) // card rises
  click(buf, 4.65, { vol: 0.035, freq: 2700 }) // transfer pill
  bell(buf, 5.32, { freq: 1568, vol: 0.05, dur: 1.1 }) // green tick
  click(buf, 6.15, { vol: 0.03, freq: 2200 }) // eye begins tracing
  warm(buf, 7.7) // "Private by default."
  bell(buf, 9.15, { freq: 1046, vol: 0.05 }) // end card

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

import { writeFile } from "node:fs/promises"
import { ffmpeg } from "../_kit/lib/ffmpeg.mjs"

const SR = 48000
const TAU = Math.PI * 2
const hz = (note) => 440 * 2 ** ((note - 69) / 12)

export async function synthTrack({ duration = 44, out }) {
  const length = Math.ceil(duration * SR)
  const resolveAt = Math.max(5, duration - 5)
  const left = new Float32Array(length)
  const right = new Float32Array(length)
  const wetL = new Float32Array(length)
  const wetR = new Float32Array(length)
  let seed = 91427
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
  const add = (start, dur, voice, gain = 1, pan = 0, send = 0) => {
    const base = Math.round(start * SR)
    const gl = Math.sqrt((1 - pan) / 2) * gain
    const gr = Math.sqrt((1 + pan) / 2) * gain
    const count = Math.min(Math.ceil(dur * SR), length - base)
    for (let i = 0; i < count; i++) {
      const at = base + i
      if (at < 0) continue
      const sample = voice(i / SR, i)
      left[at] += sample * gl
      right[at] += sample * gr
      wetL[at] += sample * gl * send
      wetR[at] += sample * gr * send
    }
  }
  const key = (start, note, gain = 0.15, pan = 0, dur = 1.7) => {
    const f = hz(note)
    add(start, dur, (t) => {
      const envelope = (1 - Math.exp(-t * 250)) * Math.exp(-t * 2.8) * Math.min(1, (dur - t) / 0.08)
      const tone = Math.sin(TAU * f * t + 0.7 * Math.exp(-t * 5) * Math.sin(TAU * f * 2 * t))
      return envelope * (tone + 0.14 * Math.sin(TAU * f * 3 * t))
    }, gain, pan, 0.38)
  }
  const kick = (start, gain = 0.7) => {
    add(start, 0.32, (t) => {
      const phase = TAU * (49 * t + 2.7 * (1 - Math.exp(-t * 42)))
      return Math.sin(phase) * Math.exp(-t * 17) + noise() * Math.exp(-t * 550) * 0.12
    }, gain)
  }
  const clap = (start, gain = 0.22) => {
    let last = 0
    add(start, 0.22, (t) => {
      const n = noise()
      const high = n - last * 0.75
      last = n
      const bursts = [0, 0.011, 0.023].reduce((v, delay) => v + (t >= delay ? Math.exp(-(t - delay) * 90) : 0), 0)
      return high * (bursts * 0.45 + Math.exp(-t * 20) * 0.3)
    }, gain, 0.06, 0.22)
  }
  const hat = (start, open = false, gain = 0.09, pan = 0.3) => {
    let last = 0
    add(start, open ? 0.18 : 0.06, (t) => {
      const n = noise()
      const high = n - last
      last = n
      return high * Math.exp(-t * (open ? 30 : 90)) * (1 - Math.exp(-t * 2200))
    }, gain, pan, 0.08)
  }
  const bass = (start, note, dur = 0.26, gain = 0.34) => {
    const f = hz(note)
    add(start, dur, (t) => {
      const envelope = Math.min(1, t / 0.012, (dur - t) / 0.055)
      return envelope * (Math.sin(TAU * f * t) + 0.25 * Math.sin(TAU * f * 2 * t) + 0.09 * Math.sin(TAU * f * 3 * t))
    }, gain)
  }
  const chords = [
    { root: 42, notes: [57, 61, 64, 68] },
    { root: 38, notes: [57, 61, 64, 66] },
    { root: 45, notes: [56, 59, 61, 64] },
    { root: 40, notes: [56, 59, 62, 66] },
  ]
  const hook = [[0, 73], [0.75, 76], [1.5, 80], [2.25, 78], [2.75, 76], [3.5, 73]]
  for (let bar = 0; 1 + bar * 2 < resolveAt; bar++) {
    const start = 1 + bar * 2
    const { root, notes } = chords[Math.floor(bar / 2) % 4]
    const breakdown = start >= 21 && start < 26
    const intro = start < 5
    for (const offset of [0, 0.75, 1.5]) {
      notes.forEach((note, j) => key(start + offset + j * 0.009, note, intro ? 0.085 : 0.105, (j - 1.5) * 0.3))
    }
    if (!intro && !breakdown) {
      for (let beat = 0; beat < 4; beat++) kick(start + beat * 0.5, beat % 2 ? 0.59 : 0.72)
      clap(start + 0.5)
      clap(start + 1.5)
      for (let e = 0; e < 8; e++) hat(start + e * 0.25 + (e % 2 ? 0.012 : 0), e % 2 === 1, e % 2 ? 0.075 : 0.045, e % 2 ? 0.38 : -0.3)
      for (const [offset, delta, dur] of [[0.25, 0, 0.21], [0.875, 12, 0.19], [1.25, 0, 0.23], [1.75, 7, 0.2]]) bass(start + offset, root + delta, dur)
      if (bar % 4 === 3) {
        for (let j = 0; j < 4; j++) hat(start + 1.5 + j * 0.125, false, 0.035 + j * 0.015, -0.45 + j * 0.3)
      }
    } else {
      bass(start, root, 0.9, 0.18)
      if (breakdown) hat(start + 0.75, false, 0.045, -0.35)
    }
    if ([2, 6, 12, 16].includes(bar)) {
      for (const [offset, note] of hook) key(start + offset, note, 0.135, Math.sin(offset * 2) * 0.28, 1.3)
    }
  }
  // Airy swells cue the story beats without competing with the melody.
  for (const landing of [...[5, 9, 13, 17, 21, 26, 30, 34].filter(time => time < resolveAt), resolveAt]) {
    let smooth = 0
    add(landing - 0.65, 0.9, (t) => {
      smooth += (noise() - smooth) * 0.065
      const envelope = t < 0.65 ? (t / 0.65) ** 2 : Math.exp(-(t - 0.65) * 22)
      return smooth * envelope
    }, 0.2, -0.1, 0.5)
  }
  if (26 < resolveAt) kick(26)
  // Resolve on Amaj9 and let the final card breathe.
  kick(resolveAt, 0.55)
  bass(resolveAt, 45, 1.6, 0.28)
  for (const [i, note] of [57, 61, 64, 68, 71].entries()) key(resolveAt + i * 0.04, note, 0.14, (i - 2) * 0.22, 4.5)
  for (const [t, n] of [[0.5, 76], [1, 73], [1.75, 71], [2.5, 69]]) key(resolveAt + t, n, 0.12, 0.15, 2.4)
  for (let i = 0; i < length; i++) {
    for (const [delay, gain, swap] of [[0.1875, 0.24, false], [0.375, 0.2, true], [0.563, 0.14, false], [0.751, 0.09, true]]) {
      const from = i - Math.round(delay * SR)
      if (from >= 0) {
        left[i] += (swap ? wetR[from] : wetL[from]) * gain
        right[i] += (swap ? wetL[from] : wetR[from]) * gain
      }
    }
  }
  let peak = 0
  for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
  const pcm = Buffer.alloc(44 + length * 4)
  pcm.write("RIFF")
  pcm.writeUInt32LE(36 + length * 4, 4)
  pcm.write("WAVE", 8)
  pcm.write("fmt ", 12)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(2, 22)
  pcm.writeUInt32LE(SR, 24)
  pcm.writeUInt32LE(SR * 4, 28)
  pcm.writeUInt16LE(4, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write("data", 36)
  pcm.writeUInt32LE(length * 4, 40)
  for (let i = 0; i < length; i++) {
    const t = i / SR
    const fade = Math.min(1, t / 0.12, Math.max(0, (duration - t) / 1.4))
    pcm.writeInt16LE(Math.round(left[i] / peak * 29000 * fade), 44 + i * 4)
    pcm.writeInt16LE(Math.round(right[i] / peak * 29000 * fade), 46 + i * 4)
  }
  const raw = out.replace(/\.wav$/, "-raw.wav")
  await writeFile(raw, pcm)
  await ffmpeg(["-i", raw, "-af", "highpass=f=30,loudnorm=I=-16:TP=-1.5:LRA=9", "-ar", "48000", "-c:a", "pcm_s24le", out])
  return out
}

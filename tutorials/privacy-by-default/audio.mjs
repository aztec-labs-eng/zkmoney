import { writeFile } from "node:fs/promises"

export async function synthAudio({ duration = 12, out }) {
  const sr = 48000
  const length = Math.round(duration * sr)
  const left = new Float32Array(length)
  const right = new Float32Array(length)
  const tau = Math.PI * 2
  const add = (start, seconds, sample, gain, pan = 0) => {
    const base = Math.round(start * sr)
    for (let i = 0; i < Math.min(seconds * sr, length - base); i++) {
      const s = sample(i / sr) * gain
      left[base + i] += s * Math.sqrt((1 - pan) / 2)
      right[base + i] += s * Math.sqrt((1 + pan) / 2)
    }
  }
  for (const [i, midi] of [48, 55, 62, 64, 71].entries()) {
    const f = 440 * 2 ** ((midi - 69) / 12)
    add(0, duration, t => {
      const envelope = Math.min(1, t / 1.8) * Math.min(1, (duration - t) / 1.5)
      return envelope * (Math.sin(tau * f * t) + 0.3 * Math.sin(tau * f * 1.0015 * t))
    }, 0.035, (i - 2) * 0.28)
  }
  for (const [i, time] of [3.1, 4.45, 8.95].entries()) {
    add(time, 0.11, t => Math.sin(tau * (620 - i * 70) * t) * Math.exp(-t * 70) * Math.min(1, t / 0.005), 0.024, (i - 1) * 0.12)
  }
  add(6.15, 3, t => {
    const envelope = Math.min(1, t / 0.18) * Math.exp(-t * 1.5) * Math.min(1, (3 - t) / 0.3)
    return envelope * (Math.sin(tau * 65.406 * t) + 0.18 * Math.sin(tau * 130.812 * t))
  }, 0.13)
  const wav = Buffer.alloc(44 + length * 4)
  wav.write('RIFF')
  wav.writeUInt32LE(36 + length * 4, 4)
  wav.write('WAVE', 8)
  wav.write('fmt ', 12)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(sr, 24)
  wav.writeUInt32LE(sr * 4, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(length * 4, 40)
  for (let i = 0; i < length; i++) {
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), 44 + i * 4)
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), 46 + i * 4)
  }
  await writeFile(out, wav)
}

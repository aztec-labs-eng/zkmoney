import { writeFile } from "node:fs/promises"

export async function synthAudio({ duration = 8, out }) {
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
  add(2.6, 0.85, t => {
    const envelope = Math.sin(Math.PI * t / 0.85) ** 2 * Math.exp(-t * 3)
    return envelope * (Math.sin(tau * 261.626 * t) + 0.3 * Math.sin(tau * 523.252 * t))
  }, 0.11)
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

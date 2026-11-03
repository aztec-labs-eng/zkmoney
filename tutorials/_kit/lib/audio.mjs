import path from "node:path"
import { ffmpeg } from "./ffmpeg.mjs"
import { synthMusic } from "./music.mjs"
import { synthSting } from "./sting.mjs"

const ms = (s) => Math.max(0, Math.round(s * 1000))

/**
 * Synthesizes the soundtrack — no assets, deterministic output. A quiet bed
 * (synthesized lofi loop when `music` is on, `"sting"` for the bouncy
 * hip-hop bed, else a detuned pad) sits under
 * everything; UI clicks, keystrokes and caption pops are generated blips
 * delayed to their timeline positions. Loudness intent: bed well under
 * clicks, clicks under pops.
 */
export async function buildAudio({ duration, clicks = [], pops = [], keys = [], clinks = [], out, music = true }) {
  const inputs = []
  const filters = []
  const stems = []
  let inputCount = 0
  const addInput = (src) => {
    inputs.push("-f", "lavfi", "-i", src)
    return inputCount++
  }
  const addFile = (p) => {
    inputs.push("-i", p)
    return inputCount++
  }

  if (music) {
    const musicFile = path.join(path.dirname(out), "music.wav")
    const synth = music === "sting" || music?.style === "sting" ? synthSting : synthMusic
    await synth({
      duration,
      out: musicFile,
      ...(typeof music === "object" ? music : {}),
    })
    const i = addFile(musicFile)
    filters.push(`[${i}:a]volume=0.45[mus]`)
    stems.push("[mus]")
  } else {
    // Pad: three partials through a lowpass, with a slow tremolo so it breathes.
    const pads = [97, 146.8, 196].map((f) => {
      const i = addInput(`sine=frequency=${f}:duration=${duration.toFixed(3)}`)
      filters.push(`[${i}:a]volume=0.33[pad${i}]`)
      return `[pad${i}]`
    })
    filters.push(
      `${pads.join("")}amix=inputs=${pads.length}:normalize=0,` +
        "lowpass=f=420,volume=0.06,tremolo=f=0.4:d=0.5[bed]",
    )
    stems.push("[bed]")
  }

  const blip = (t, freq, dur, vol, tag) => {
    const i = addInput(`sine=frequency=${freq}:duration=${dur}`)
    filters.push(
      `[${i}:a]volume=${vol},afade=t=out:st=0:d=${dur}[${tag}s]`,
      `[${tag}s]adelay=${ms(t)}|${ms(t)}[${tag}]`,
    )
    stems.push(`[${tag}]`)
  }
  clicks.forEach((t, i) => blip(t, 1900, 0.05, 0.5, `c${i}`))
  pops.forEach((t, i) => blip(t, 660, 0.08, 0.34, `p${i}`))
  keys.forEach((t, i) => blip(t, 1450, 0.025, 0.16, `k${i}`))
  clinks.forEach((t, i) => blip(t, 3100, 0.05, 0.15, `m${i}`)) // coin clink — bright metallic ping

  filters.push(
    `${stems.join("")}amix=inputs=${stems.length}:normalize=0,` +
      `afade=t=in:st=0:d=1.2,afade=t=out:st=${Math.max(0, duration - 1.6).toFixed(3)}:d=1.6,` +
      `aformat=sample_rates=48000:channel_layouts=stereo[aout]`,
  )

  await ffmpeg([
    ...inputs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[aout]",
    "-t",
    duration.toFixed(3),
    out,
  ])
  return out
}

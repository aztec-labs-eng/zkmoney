import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { performance } from "node:perf_hooks"

/**
 * Records frames of `page` into `dir` via CDP `Page.startScreencast`:
 * Chromium pushes a frame every time the compositor produces one (~60fps
 * while anything moves, nothing while the page is idle), so motion lands in
 * the video at real cadence instead of the old ~150ms screenshot poll. Each
 * frame's arrival time (seconds, shared perf clock) goes into the array
 * `finish()` returns; render.mjs turns that into the edit timeline.
 *
 * Frames arrive as JPEGs — flat UI stays crisp at quality 90, and the push
 * path can't emit PNGs fast enough at 4K. Beat proofs still take a PNG
 * `snapShot` via captureScreenshot.
 */
export async function startRecorder(page, dir, { maxWidth = 3840, maxHeight = 2160 } = {}) {
  const session = await page.context().newCDPSession(page)
  await mkdir(dir, { recursive: true })
  const t0 = performance.now()
  const now = () => (performance.now() - t0) / 1000
  const frames = []
  const pending = []
  let stopping = false
  let failure
  let retries = 0

  session.on("Page.screencastFrame", (ev) => {
    if (stopping) return
    const file = `f${String(frames.length).padStart(5, "0")}.jpg`
    frames.push({ file, at: now() })
    pending.push(
      writeFile(path.join(dir, file), Buffer.from(ev.data, "base64"), { flag: "wx" }).catch(
        (error) => {
          failure ??= error
        },
      ),
    )
    // The stream stalls without an ack — fire and forget, never await it here.
    session.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => {})
  })

  await session.send("Page.enable")
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 90,
    maxWidth,
    maxHeight,
    everyNthFrame: 1,
  })

  return {
    now,
    /** Full-res PNG of the current view, stored as `<name>.png` in dir. */
    async snapShot(name) {
      const { data } = await session.send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: false,
      })
      const file = `${name}.png`
      await writeFile(path.join(dir, file), Buffer.from(data, "base64"), { flag: "wx" })
      return file
    },
    async finish() {
      stopping = true
      await session.send("Page.stopScreencast").catch(() => {})
      // One last still so the timeline always has an end frame, even if the
      // page sat idle and the screencast emitted nothing recently. JPEG like
      // every other frame: the concat demuxer picks one codec per segment.
      let jpg
      for (let attempt = 0; ; attempt++) {
        try {
          const { data } = await session.send("Page.captureScreenshot", {
            format: "jpeg",
            quality: 95,
            fromSurface: true,
            captureBeyondViewport: false,
          })
          jpg = Buffer.from(data, "base64")
          break
        } catch (error) {
          // Navigation can briefly leave Chromium without an active renderer.
          if (
            page.isClosed() ||
            attempt >= 9 ||
            !String(error).includes("Not attached to an active page")
          ) {
            throw error
          }
          retries++
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      }
      const file = `f${String(frames.length).padStart(5, "0")}.jpg`
      await writeFile(path.join(dir, file), jpg, { flag: "wx" })
      frames.push({ file, at: now() })
      await Promise.all(pending)
      if (failure) throw failure
      return { frames, captureRetries: retries, endedAt: now() }
    },
  }
}

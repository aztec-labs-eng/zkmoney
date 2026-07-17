import { useEffect, useRef } from "react"
import { useEngine } from "../engine/context"
import { makeView } from "./draw"
import { paint } from "./scenes"

/** Minimal roundRect fallback for older canvases. */
function ensureRoundRect(): void {
  const proto = CanvasRenderingContext2D.prototype as {
    roundRect?: (x: number, y: number, w: number, h: number, r: number | number[]) => void
    rect: (x: number, y: number, w: number, h: number) => void
  }
  if (typeof proto.roundRect === "function") return
  proto.roundRect = function (this: CanvasRenderingContext2D, x, y, w, h) {
    this.rect(x, y, w, h)
  }
}

/** The 2D diagram layer. With WebGL alive underneath (`full=false`) it draws
 * halos + diagrams on a transparent canvas; without WebGL (`full=true`) it also
 * paints the backdrop, dust, and the note itself, so the journey never blanks.
 * Every frame derives from the scroll engine's state plus an ambient clock that
 * only breathes — identical scroll positions render identical compositions in
 * both directions. */
export function Stage({ full }: { full: boolean }) {
  const engine = useEngine()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ensureRoundRect()
      ctx = canvas.getContext("2d")
    } catch {
      ctx = null
    }
    if (!ctx) return
    const c = ctx

    const params = new URLSearchParams(window.location.search)
    const freeze = params.has("freeze")
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const ambientOn = !freeze && !reduceMotion

    let dpr = Math.min(window.devicePixelRatio || 1, 2)
    let w = 0
    let h = 0
    let raf = 0
    let slowFrames = 0
    const start = performance.now()

    const resize = () => {
      w = window.innerWidth
      h = window.innerHeight
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      c.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener("resize", resize)

    let last = performance.now()
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = now - last
      last = now
      if (dt > 34) slowFrames++
      else slowFrames = Math.max(0, slowFrames - 1)
      if (slowFrames > 45 && dpr > 1 && !freeze) {
        dpr = 1
        slowFrames = 0
        resize()
      }
      const s = engine.getState()
      const v = makeView(w, h, ambientOn ? (now - start) / 1000 : 0)
      paint(c, v, s.position.index, s.position.local, s.position.global, full)
    }
    raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener("resize", resize)
    }
  }, [engine, full])

  return (
    <div className="dw-stage" aria-hidden="true" data-mode={full ? "full" : "overlay"}>
      <canvas ref={canvasRef} data-testid="stage-canvas" />
    </div>
  )
}

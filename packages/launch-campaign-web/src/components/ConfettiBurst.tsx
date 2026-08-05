import { useEffect, useRef } from "react"

const COLORS = ["#fe708b", "#56e79d", "#eed04e", "#47b3ff", "#ad33ff", "#ff9f43", "#f368e0"]

/** One-shot canvas confetti; renders nothing after the pieces settle. */
export function ConfettiBurst({
  pieces = 140,
  duration = 3200,
}: {
  pieces?: number
  duration?: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const parent = canvas.parentElement
    const width = (canvas.width = parent?.clientWidth ?? window.innerWidth)
    const height = (canvas.height = parent?.clientHeight ?? window.innerHeight)

    const confetti = Array.from({ length: pieces }, () => ({
      x: Math.random() * width,
      y: -20 - Math.random() * height * 0.5,
      w: 5 + Math.random() * 6,
      h: 8 + Math.random() * 8,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      vy: 1.5 + Math.random() * 2.5,
      vx: -1 + Math.random() * 2,
      rot: Math.random() * Math.PI,
      vrot: -0.1 + Math.random() * 0.2,
    }))

    const start = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const t = now - start
      ctx.clearRect(0, 0, width, height)
      const fade = t > duration - 600 ? Math.max(0, (duration - t) / 600) : 1
      ctx.globalAlpha = fade
      for (const p of confetti) {
        p.x += p.vx + Math.sin((t / 400 + p.rot) * 2) * 0.6
        p.y += p.vy
        p.rot += p.vrot
        if (p.y > height + 20) continue
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rot)
        ctx.fillStyle = p.color
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, Math.abs(Math.sin(t / 300 + p.rot)) * p.h)
        ctx.restore()
      }
      if (t < duration) raf = requestAnimationFrame(tick)
      else ctx.clearRect(0, 0, width, height)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [pieces, duration])

  return <canvas ref={canvasRef} className="lcw-confetti" aria-hidden />
}

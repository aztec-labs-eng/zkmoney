import { useEffect, useRef } from "react"
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Scene,
  WebGLRenderer,
} from "three"
import { makeView } from "../canvas/draw"
import { posesFor, type NotePose } from "../canvas/poses"
import { SCENES } from "../canvas/scenes"
import { useEngine } from "../engine/context"
import { rng } from "../engine/seeded"
import { createGem, type PoseIn } from "./gem"
import { glowSprite } from "./sprites"

const CAM_Z = 14
const FOV = 38

function starfield(count: number, seedLabel: string, size: number, opacity: number) {
  const r = rng(seedLabel)
  const geom = new BufferGeometry()
  const pos = new Float32Array(count * 3)
  const col = new Float32Array(count * 3)
  const purple = new Color("#8a7fd6")
  const dim = new Color("#8d93b8")
  const c = new Color()
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (r() - 0.5) * 30
    pos[i * 3 + 1] = (r() - 0.5) * 26
    pos[i * 3 + 2] = -1 - r() * 9
    c.lerpColors(dim, purple, r())
    col.set([c.r, c.g, c.b], i * 3)
  }
  geom.setAttribute("position", new BufferAttribute(pos, 3))
  geom.setAttribute("color", new BufferAttribute(col, 3))
  const mat = new PointsMaterial({
    size,
    map: glowSprite("rgba(255,255,255,0.9)"),
    vertexColors: true,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: AdditiveBlending,
    sizeAttenuation: true,
  })
  return new Points(geom, mat)
}

/** The WebGL layer: 3D note gem(s), depth starfield, and nebula backdrop. All
 * choreography derives from the scroll engine's state through the same pose
 * system the 2D overlay uses; ambient time only breathes and is frozen under
 * ?freeze=1 and prefers-reduced-motion. */
export function ThreeStage({
  onFallback,
  onReady,
}: {
  onFallback: () => void
  onReady: () => void
}) {
  const engine = useEngine()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let renderer: WebGLRenderer
    try {
      renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" })
      if (!renderer.getContext()) throw new Error("no webgl context")
    } catch {
      onFallback()
      return
    }

    const params = new URLSearchParams(window.location.search)
    const freeze = params.has("freeze")
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const ambientOn = !freeze && !reduceMotion

    const scene = new Scene()
    const camera = new PerspectiveCamera(FOV, 1, 0.1, 120)
    camera.position.set(0, 0, CAM_Z)

    renderer.setClearColor(new Color("#070707"), 1)

    // Nebula backdrop: three soft glow planes far behind the action.
    const nebula = new Group()
    const nebulaDefs = [
      { color: "rgba(120, 20, 220, 0.55)", x: 7, y: -7, z: -16, s: 30 },
      { color: "rgba(20, 90, 220, 0.4)", x: -8, y: 7, z: -18, s: 26 },
      { color: "rgba(60, 40, 160, 0.4)", x: 0, y: -2, z: -20, s: 38 },
    ]
    const nebulaMats: MeshBasicMaterial[] = []
    for (const d of nebulaDefs) {
      const mat = new MeshBasicMaterial({
        map: glowSprite(d.color),
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        opacity: 0.6,
      })
      const mesh = new Mesh(new PlaneGeometry(d.s, d.s), mat)
      mesh.position.set(d.x, d.y, d.z)
      nebula.add(mesh)
      nebulaMats.push(mat)
    }
    scene.add(nebula)

    const starsNear = starfield(210, "stars-near", 0.075, 0.5)
    const starsFar = starfield(340, "stars-far", 0.045, 0.35)
    scene.add(starsNear, starsFar)

    const gem = createGem()
    const mini = createGem()
    scene.add(gem.group, mini.group)

    let w = 0
    let h = 0
    let dpr = Math.min(window.devicePixelRatio || 1, 2)
    const resize = () => {
      w = window.innerWidth
      h = window.innerHeight
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setPixelRatio(dpr)
      renderer.setSize(w, h, false)
    }
    resize()
    window.addEventListener("resize", resize)

    // Gentle pointer parallax (desktop only, eased, off when ambient is off).
    let swayX = 0
    let swayY = 0
    let targetSwayX = 0
    let targetSwayY = 0
    const onPointer = (e: PointerEvent) => {
      targetSwayX = (e.clientX / w - 0.5) * 2
      targetSwayY = (e.clientY / h - 0.5) * 2
    }
    const onPointerLeave = () => {
      targetSwayX = 0
      targetSwayY = 0
    }
    if (ambientOn && window.matchMedia("(pointer: fine)").matches) {
      window.addEventListener("pointermove", onPointer, { passive: true })
      window.document.documentElement.addEventListener("pointerleave", onPointerLeave)
    }

    const onLost = (e: Event) => {
      e.preventDefault()
      onFallback()
    }
    canvas.addEventListener("webglcontextlost", onLost)

    const worldPerPx = () => (2 * CAM_Z * Math.tan((FOV * Math.PI) / 360)) / h
    const toPoseIn = (p: NotePose): PoseIn => {
      const k = worldPerPx()
      return {
        x: (p.x - w / 2) * k,
        y: (h / 2 - p.y) * k,
        scale: p.r * k,
        open: p.open,
        alpha: p.alpha,
        formed: p.formed,
        hue: p.hue,
        flatten: p.flatten,
      }
    }

    let raf = 0
    let slowFrames = 0
    let announcedReady = false
    let last = performance.now()
    const start = last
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
      const t = ambientOn ? (now - start) / 1000 : 0
      const s = engine.getState()
      const v = makeView(w, h, t)
      const poses = posesFor(s.position.index, v, s.position.local)

      // Scroll-driven rotation keeps the gem alive and is fully reversible.
      const spin = 0.3 + s.position.global * 0.42 + t * 0.05
      gem.update(toPoseIn(poses.main), t, spin)
      if (poses.mini) {
        mini.update(toPoseIn(poses.mini), t, spin * 1.6)
        mini.group.visible = true
      } else {
        mini.group.visible = false
      }

      // Depth parallax: one world-space drift, perspective does the rest.
      const drift = s.position.global * 0.32
      starsNear.position.y = drift
      starsFar.position.y = drift * 0.6
      nebula.position.y = drift * 0.25 + Math.sin(t * 0.05) * 0.3
      const lift = 0.35 + 0.65 * Math.sin(Math.min(s.position.global / SCENES.length, 1) * Math.PI)
      nebulaMats[0].opacity = 0.35 + lift * 0.4
      nebulaMats[1].opacity = 0.25 + lift * 0.35
      nebulaMats[2].opacity = 0.3 + lift * 0.3

      swayX += (targetSwayX - swayX) * 0.04
      swayY += (targetSwayY - swayY) * 0.04
      camera.position.x = swayX * 0.45
      camera.position.y = -swayY * 0.3
      camera.lookAt(0, 0, 0)

      renderer.render(scene, camera)
      if (!announcedReady) {
        announcedReady = true
        onReady()
      }
    }
    raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener("resize", resize)
      window.removeEventListener("pointermove", onPointer)
      window.document.documentElement.removeEventListener("pointerleave", onPointerLeave)
      canvas.removeEventListener("webglcontextlost", onLost)
      gem.dispose()
      mini.dispose()
      for (const stars of [starsNear, starsFar]) {
        stars.geometry.dispose()
        const m = stars.material as PointsMaterial
        m.map?.dispose()
        m.dispose()
      }
      for (const m of nebulaMats) {
        m.map?.dispose()
        m.dispose()
      }
      renderer.dispose()
    }
  }, [engine, onFallback, onReady])

  return (
    <div className="dw-stage" aria-hidden="true">
      <canvas ref={canvasRef} data-testid="stage-webgl" />
    </div>
  )
}

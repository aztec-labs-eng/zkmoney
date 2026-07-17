import type { TimelinePosition } from "./timeline"
import { clamp01 } from "./math"

export interface ScrollState {
  y: number
  vw: number
  vh: number
  position: TimelinePosition
  /** Last observed scroll direction; 0 until first movement. */
  direction: 1 | -1 | 0
  /** Smoothed velocity in px/s. Purely cosmetic — never drives layout decisions. */
  velocity: number
}

type Listener = (state: ScrollState) => void

/** Derives journey state from the real document scroll position and the measured
 * chapter sections. All state is a pure function of scrollY, so any scroll
 * position — reached from either direction, a refresh, or a deep link — renders
 * the same frame. */
export class ScrollEngine {
  private ids: string[]
  private sections = new Map<string, HTMLElement>()
  private tops: number[] = []
  private heights: number[] = []
  private listeners = new Set<Listener>()
  private state: ScrollState
  private raf = 0
  private dirty = true
  private lastY = 0
  private lastT = 0
  private resizeObserver: ResizeObserver | null = null
  private running = false

  constructor(chapterIds: string[]) {
    this.ids = chapterIds
    this.state = {
      y: 0,
      vw: 0,
      vh: 0,
      position: { index: 0, local: 0, global: 0 },
      direction: 0,
      velocity: 0,
    }
  }

  registerSection(id: string, el: HTMLElement | null): void {
    if (el) this.sections.set(id, el)
    else this.sections.delete(id)
    this.dirty = true
    this.measure()
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    fn(this.state)
    return () => this.listeners.delete(fn)
  }

  getState(): ScrollState {
    return this.state
  }

  start(): void {
    if (this.running || typeof window === "undefined") return
    this.running = true
    window.addEventListener("scroll", this.onScroll, { passive: true })
    window.addEventListener("resize", this.onResize)
    this.resizeObserver = new ResizeObserver(() => {
      this.measure()
      this.dirty = true
    })
    this.resizeObserver.observe(document.documentElement)
    this.measure()
    this.lastT = performance.now()
    const loop = (t: number) => {
      this.raf = requestAnimationFrame(loop)
      this.tick(t)
    }
    this.raf = requestAnimationFrame(loop)
  }

  destroy(): void {
    if (!this.running) return
    this.running = false
    cancelAnimationFrame(this.raf)
    window.removeEventListener("scroll", this.onScroll)
    window.removeEventListener("resize", this.onResize)
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.listeners.clear()
  }

  scrollToChapter(id: string, behavior: ScrollBehavior = "smooth"): void {
    const el = this.sections.get(id)
    if (!el) return
    window.scrollTo({ top: el.offsetTop, behavior })
  }

  private onScroll = () => {
    this.dirty = true
  }

  private onResize = () => {
    this.measure()
    this.dirty = true
  }

  private measure(): void {
    this.tops = []
    this.heights = []
    for (const id of this.ids) {
      const el = this.sections.get(id)
      if (!el) {
        this.tops.push(Number.POSITIVE_INFINITY)
        this.heights.push(1)
        continue
      }
      this.tops.push(el.offsetTop)
      this.heights.push(el.offsetHeight)
    }
  }

  private tick(t: number): void {
    if (!this.dirty) {
      this.lastT = t
      return
    }
    this.dirty = false
    const y = window.scrollY
    const vh = window.innerHeight
    const vw = window.innerWidth
    const dt = Math.max(1, t - this.lastT)
    const dy = y - this.lastY
    const instV = (dy / dt) * 1000
    const velocity = this.state.velocity * 0.8 + instV * 0.2
    const direction: 1 | -1 | 0 = dy > 0 ? 1 : dy < 0 ? -1 : this.state.direction
    this.lastY = y
    this.lastT = t

    let index = 0
    for (let i = this.ids.length - 1; i >= 0; i--) {
      if (Number.isFinite(this.tops[i]) && y >= this.tops[i] - 1) {
        index = i
        break
      }
    }
    const playable = Math.max(1, this.heights[index] - vh)
    const local = clamp01((y - this.tops[index]) / playable)
    const position: TimelinePosition = { index, local, global: index + local }

    this.state = { y, vw, vh, position, direction, velocity }
    for (const fn of this.listeners) fn(this.state)
  }
}

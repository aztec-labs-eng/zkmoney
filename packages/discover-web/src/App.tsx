import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { Stage } from "./canvas/Stage"
import { ChapterNav } from "./components/ChapterNav"
import { ChapterSection } from "./components/ChapterSection"
import { FinaleContent } from "./components/Finale"
import { Header } from "./components/Header"
import { CHAPTERS, CHAPTER_IDS } from "./content/chapters"
import type { SiteMode } from "./content/types"
import { EngineProvider, useCurrentChapter, useEngine } from "./engine/context"
import { ScrollEngine } from "./engine/ScrollEngine"

/** three.js loads as its own chunk so copy + 2D paint immediately. */
const ThreeStage = lazy(() =>
  import("./three/ThreeStage").then((m) => ({ default: m.ThreeStage })),
)

/** If the 3D chunk fails to load or crashes, hand the frame to the 2D layer. */
class StageBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onError()
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

export function App({ mode }: { mode: SiteMode }) {
  return (
    <>
      <span id="top" />
      <a className="dw-skip-link" href="#main">
        Skip to content
      </a>
      <Header />
      <CinematicJourney mode={mode} />
    </>
  )
}

function CinematicJourney({ mode }: { mode: SiteMode }) {
  const engine = useMemo(() => new ScrollEngine(CHAPTER_IDS), [])
  // The 2D layer owns the full frame until WebGL has produced its first frame;
  // if WebGL is unavailable or its context dies, the 2D layer keeps it forever.
  const [webgl, setWebgl] = useState<"loading" | "on" | "off">("loading")
  const fallback = useCallback(() => setWebgl("off"), [])
  const ready = useCallback(() => setWebgl("on"), [])

  useEffect(() => {
    engine.start()
    return () => engine.destroy()
  }, [engine])

  return (
    <EngineProvider engine={engine}>
      <DeepLinks />
      {webgl !== "off" && (
        <StageBoundary onError={fallback}>
          <Suspense fallback={null}>
            <ThreeStage onFallback={fallback} onReady={ready} />
          </Suspense>
        </StageBoundary>
      )}
      <Stage full={webgl !== "on"} />
      <ChapterNav />
      <main id="main" className="dw-journey" data-experience="cinematic">
        <h1 className="dw-sr-only">Discover zk.money — private money that feels normal</h1>
        {CHAPTERS.slice(0, -1).map((c, i) => (
          <ChapterSection key={c.id} chapter={c} index={i} />
        ))}
        <FinaleSection mode={mode} />
      </main>
    </EngineProvider>
  )
}

function FinaleSection({ mode }: { mode: SiteMode }) {
  const engine = useEngine()
  const finale = CHAPTERS[CHAPTERS.length - 1]
  return (
    <section
      ref={(el) => engine.registerSection(finale.id, el)}
      id={finale.id}
      className="dw-chapter"
      aria-labelledby={`${finale.id}-title`}
    >
      <FinaleContent mode={mode} />
    </section>
  )
}

/** Deep links, history, and the URL's chapter reflection. */
function DeepLinks() {
  const engine = useEngine()
  const current = useCurrentChapter()
  const booted = useRef(false)

  // Initial deep link: sections don't exist until React renders, so the browser's
  // own anchor jump can't work — perform it once layout has settled.
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (id && CHAPTER_IDS.includes(id)) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          engine.scrollToChapter(id, "instant")
          booted.current = true
        }),
      )
    } else {
      booted.current = true
    }
  }, [engine])

  // Back/forward: if the browser didn't restore the position itself, do it.
  useEffect(() => {
    const onPop = () => {
      const id = window.location.hash.slice(1)
      if (!id || !CHAPTER_IDS.includes(id)) return
      const el = document.getElementById(id)
      if (!el) return
      if (Math.abs(el.offsetTop - window.scrollY) > 60) engine.scrollToChapter(id, "instant")
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [engine])

  // Reflect the current chapter in the URL (replace, never push).
  useEffect(() => {
    if (!booted.current) return
    const id = CHAPTER_IDS[current]
    const target = current === 0 ? window.location.pathname + window.location.search : `#${id}`
    const now = window.location.hash ? window.location.hash : window.location.pathname + window.location.search
    if (current === 0 && !window.location.hash) return
    if (now === target) return
    history.replaceState(null, "", target)
  }, [current])

  return null
}

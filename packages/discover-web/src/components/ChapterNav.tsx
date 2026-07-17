import { CHAPTERS } from "../content/chapters"
import { useCurrentChapter, useEngine } from "../engine/context"

/** Restrained right-rail chapter indicator with anchored deep links. */
export function ChapterNav() {
  const engine = useEngine()
  const current = useCurrentChapter()
  return (
    <nav className="dw-nav" aria-label="Chapters">
      {CHAPTERS.map((c, i) => (
        <a
          key={c.id}
          href={`#${c.id}`}
          aria-current={current === i}
          aria-label={`Chapter ${i + 1}: ${c.nav}`}
          onClick={(e) => {
            e.preventDefault()
            history.pushState(null, "", `#${c.id}`)
            engine.scrollToChapter(c.id)
          }}
        >
          <span className="dw-nav-label">{c.nav}</span>
        </a>
      ))}
    </nav>
  )
}

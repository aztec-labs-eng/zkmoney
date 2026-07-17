import { useCallback } from "react"
import type { ChapterContent } from "../content/types"
import { useEngine } from "../engine/context"
import { Reveal } from "../engine/Reveal"
import { DetailDisclosure } from "./DetailDisclosure"

/** A reveal window that is already fully open at progress 0. */
const IMMEDIATE: [number, number] = [-1, -0.5]

/** One journey chapter: a tall semantic section with an sr-only telling of the
 * scene and a pinned, scroll-choreographed copy layer for sighted visitors. */
export function ChapterSection({ chapter, index }: { chapter: ChapterContent; index: number }) {
  const engine = useEngine()
  const ref = useCallback(
    (el: HTMLElement | null) => engine.registerSection(chapter.id, el),
    [engine, chapter.id],
  )

  return (
    <section
      ref={ref}
      id={chapter.id}
      className="dw-chapter"
      style={{ height: `${chapter.length * 100}svh` }}
      aria-labelledby={`${chapter.id}-title`}
      data-chapter-index={index}
    >
      <div className="dw-sr-only">
        <h2 id={`${chapter.id}-title`}>{chapter.heading}</h2>
        {chapter.paragraphs.map((t, i) => (
          <p key={i}>{t}</p>
        ))}
        {chapter.beats?.map((t, i) => (
          <p key={`b${i}`}>{t}</p>
        ))}
        {chapter.detail && (
          <>
            <h3>{chapter.detail.title}</h3>
            {chapter.detail.body.map((t, i) => (
              <p key={`d${i}`}>{t}</p>
            ))}
          </>
        )}
        <p>{chapter.sceneDescription}</p>
      </div>
      <div className="dw-pin">
        <div className="dw-copy">
          {/* The opening chapter's copy is present from the very first frame. */}
          {chapter.kicker && (
            <Reveal
              chapter={index}
              in={index === 0 ? IMMEDIATE : [0.02, 0.1]}
              out={[0.86, 0.97]}
              as="p"
              className="dw-kicker"
            >
              <span className="zkm-gradient-text zkm-gradient-text--brand" style={{ fontSize: "inherit" }}>
                {chapter.kicker}
              </span>
            </Reveal>
          )}
          <Reveal
            chapter={index}
            in={index === 0 ? IMMEDIATE : [0.03, 0.13]}
            out={[0.86, 0.97]}
            as="h2"
            className="dw-heading"
          >
            {chapter.heading}
          </Reveal>
          {chapter.paragraphs.map((t, i) => (
            <Reveal
              key={i}
              chapter={index}
              in={index === 0 ? (i === 0 ? IMMEDIATE : [0.02, 0.06]) : [0.09 + i * 0.05, 0.2 + i * 0.05]}
              out={[0.86, 0.97]}
              as="p"
              className="dw-para"
            >
              {t}
            </Reveal>
          ))}
          {chapter.beats?.map((t, i) => (
            <Reveal
              key={`b${i}`}
              chapter={index}
              in={[0.42 + i * 0.08, 0.54 + i * 0.08]}
              out={[0.86, 0.97]}
              as="p"
              className="dw-beat"
            >
              {t}
            </Reveal>
          ))}
          {chapter.detail && (
            <Reveal chapter={index} in={[0.5, 0.62]} out={[0.88, 0.97]}>
              <DetailDisclosure detail={chapter.detail} chapter={index} />
            </Reveal>
          )}
        </div>
        {index === 0 && (
          <Reveal chapter={0} in={IMMEDIATE} out={[0.03, 0.1]} rise={0} className="dw-scroll-cue">
            <span>Scroll</span>
            <svg width="14" height="18" viewBox="0 0 14 18">
              <path
                d="M7 1v14M2 10.5 7 16l5-5.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </Reveal>
        )}
      </div>
    </section>
  )
}

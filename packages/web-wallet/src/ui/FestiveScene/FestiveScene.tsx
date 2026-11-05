import { memo, useId, useReducer, useRef, useState } from "react"
import type { CSSProperties } from "react"
import { useStore } from "@obsidion/front-core"
import { wallClock } from "../../lib/clock"
import copy from "./FestiveScene.copy"
import styles from "./FestiveScene.module.css"
import { isChristmasSeason } from "./festiveSeason"
import { INITIAL_SNOWMAN, snowman } from "./snowman"

/** `?festive` previews the scene out of season. Read at load, since the first redirect drops it. */
const PREVIEWED = new URLSearchParams(location.search).has("festive")

/** A fixed pseudo-random spread, so every mount draws the same sky. */
const FLAKES = Array.from({ length: 40 }, (_, i) => {
  const r = (salt: number) => {
    const x = Math.sin((i + 1) * salt) * 43758.5453
    return x - Math.floor(x)
  }
  return {
    left: r(12.9898) * 100,
    size: 2 + r(78.233) * 3,
    fall: 11 + r(39.425) * 10,
    sway: 3 + r(17.31) * 3,
    offset: r(93.989) * 30,
    drift: (r(27.17) - 0.5) * 80,
    opacity: 0.3 + r(51.73) * 0.45,
  }
})

/** Seconds per sleigh cycle, and how long after page load it first flies. */
const SLEIGH_CYCLE = 90
const SLEIGH_FIRST = 4

/** The landing's Christmas season: snow, Santa's sleigh now and then, and a snowman to poke. */
export function FestiveScene() {
  const inSeason = useStore(wallClock, isChristmasSeason)
  if (!inSeason && !PREVIEWED) return null
  return (
    <>
      <Sky />
      <Snowman />
    </>
  )
}

const Sky = memo(function Sky() {
  // Animation phase follows page time, so the pre-boot landing hands over without a jump.
  const [phase] = useState(() => performance.now() / 1000)
  const delay = (offset: number, period: number) => `${-((phase + offset) % period)}s`
  return (
    <div className={styles.sky} aria-hidden>
      {FLAKES.map((flake, i) => (
        <span
          key={i}
          className={styles.flake}
          style={
            {
              "left": `${flake.left}%`,
              "opacity": flake.opacity,
              "animationDuration": `${flake.fall}s, ${flake.sway}s`,
              // The sway alternates, so its cycle is two runs.
              "animationDelay": `${delay(flake.offset, flake.fall)}, ${delay(
                flake.offset,
                2 * flake.sway,
              )}`,
              "--size": `${flake.size}px`,
              "--drift": `${flake.drift}px`,
            } as CSSProperties
          }
        />
      ))}
      <div
        className={styles.sleigh}
        style={{
          animationDuration: `${SLEIGH_CYCLE}s`,
          animationDelay: delay(SLEIGH_CYCLE - SLEIGH_FIRST, SLEIGH_CYCLE),
        }}
      >
        <SleighArt />
      </div>
    </div>
  )
})

function Snowman() {
  const [{ nose, line, reaction, beat }, send] = useReducer(snowman, INITIAL_SNOWMAN)
  const figure = useRef<HTMLButtonElement>(null)
  const flight =
    nose === "falling" ? styles.falling : nose === "returning" ? styles.returning : undefined
  return (
    <div className={styles.snowman}>
      <div className={styles.stage}>
        <SnowDrift />
        <button
          ref={figure}
          type="button"
          className={`zkm-btn-reset ${styles.figure}`}
          aria-label={copy.poke}
          onClick={() => send("poke")}
        >
          <span key={beat} className={`${styles.body} ${reaction ? styles[reaction] : ""}`}>
            <SnowmanArt nose={nose === "on"} gasp={nose === "falling" || nose === "off"} />
          </span>
        </button>
        {nose === "off" && (
          <button
            type="button"
            className={`zkm-btn-reset ${styles.carrot} ${styles.grounded}`}
            aria-label={copy.fixNose}
            onClick={() => {
              send("fix")
              figure.current?.focus()
            }}
          >
            <CarrotArt />
          </button>
        )}
        {flight && (
          <span
            aria-hidden
            className={`${styles.carrot} ${flight}`}
            onAnimationEnd={() => send("settled")}
          >
            <CarrotArt />
          </span>
        )}
      </div>
      <div aria-live="polite" className={styles.voice}>
        {line && (
          <p key={beat} className={styles.bubble} onAnimationEnd={() => send("hush")}>
            {copy.lines[line]}
          </p>
        )}
      </div>
    </div>
  )
}

function CarrotArt() {
  return (
    <svg viewBox="0 0 19 8" width="19" height="8" aria-hidden>
      <CarrotPaths />
    </svg>
  )
}

function CarrotPaths() {
  return (
    <>
      <path d="M18 .6Q19.6 4 18 7.4L1.4 4.7Q0 4 1.4 3.3Z" fill="#f2862e" />
      <path
        d="M14.5 1.6v4.8M10.5 2.4v3.2M6.5 3v2"
        stroke="#c45f17"
        strokeWidth=".8"
        strokeLinecap="round"
      />
    </>
  )
}

/** Drawn in the stage's 160×150 coordinates; the figure's box starts at x 56. */
function SnowmanArt({ nose, gasp }: { nose: boolean; gasp: boolean }) {
  const snow = useId()
  return (
    <svg viewBox="56 0 100 150" width="100" height="150" aria-hidden>
      <defs>
        <radialGradient id={snow} cx="38%" cy="30%" r="80%">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset=".65" stopColor="#e8edf8" />
          <stop offset="1" stopColor="#b9c4dd" />
        </radialGradient>
      </defs>
      <g stroke="#6e4c30" strokeWidth="2.6" strokeLinecap="round" fill="none">
        <path d="M88 74 70 60M76 65l-4-8M76 65l-8 1" />
        <path className={styles.wave} d="M124 74l18-14M136 65l4-8M136 65l8 1" />
      </g>
      <circle cx="106" cy="116" r="29" fill={`url(#${snow})`} />
      <circle cx="106" cy="76" r="21" fill={`url(#${snow})`} />
      <circle cx="106" cy="42" r="15" fill={`url(#${snow})`} />
      <g fill="#1d1d26">
        <circle cx="106" cy="71" r="2" />
        <circle cx="106" cy="81" r="2" />
        <circle cx="106" cy="104" r="2.3" />
        <circle cx="106" cy="116" r="2.3" />
      </g>
      <path d="M91 54q15 9 30 0v6q-15 9-30 0Z" fill="#1f8a5b" />
      <path d="M113 59l7-1 1 21-7 1Z" fill="#1f8a5b" />
      <path d="M114 77l7-1M114.5 80.5v3M117 80v3.5M119.5 80v3" stroke="#e9f4ee" strokeWidth=".9" />
      <g className={styles.eyes} fill="#1d1d26">
        <circle cx="100.5" cy="39" r="1.9" />
        <circle cx="111.5" cy="39" r="1.9" />
      </g>
      {gasp ? (
        <ellipse cx="106" cy="50" rx="2.2" ry="2.7" fill="#1d1d26" />
      ) : (
        <g fill="#1d1d26">
          <circle cx="99.5" cy="48" r="1.1" />
          <circle cx="102.5" cy="49.6" r="1.1" />
          <circle cx="106" cy="50.2" r="1.1" />
          <circle cx="109.5" cy="49.6" r="1.1" />
          <circle cx="112.5" cy="48" r="1.1" />
        </g>
      )}
      {nose && (
        <g transform="translate(89 42)">
          <CarrotPaths />
        </g>
      )}
      <g className={styles.hat}>
        <path
          d="M92 31C93 16 103 7 115 8c9 1 14 7 15 15-4-4-9-5-12-3 1 3 2 7 2 11Z"
          fill="#d42a3c"
        />
        <path d="M118 20c1 3 2 7 2 11h-5c0-4-1-8-3-11Z" fill="#a91d2e" />
        <rect x="89" y="27" width="34" height="7.5" rx="3.75" fill="#f4f6fb" />
        <circle cx="130" cy="24" r="4.6" fill="#f4f6fb" />
      </g>
    </svg>
  )
}

/** The snowbank under the snowman, which also catches his nose. */
function SnowDrift() {
  const fade = useId()
  return (
    <svg className={styles.drift} viewBox="0 0 160 150" width="160" height="150" aria-hidden>
      <defs>
        <linearGradient id={fade} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#eef2fb" stopOpacity="0" />
          <stop offset=".25" stopColor="#eef2fb" stopOpacity=".9" />
          <stop offset="1" stopColor="#eef2fb" />
        </linearGradient>
      </defs>
      <path d="M0 150c18-10 40-14 70-14s66 2 90 6v8Z" fill={`url(#${fade})`} />
      <ellipse cx="106" cy="145" rx="30" ry="3.2" fill="#b9c4dd" opacity=".55" />
    </svg>
  )
}

function SleighArt() {
  return (
    <svg viewBox="0 -2 150 50" width="150" height="50" fill="currentColor" aria-hidden>
      <g fill="none" stroke="currentColor" strokeLinecap="round">
        <path d="M2 40q-2 6 4 6h38q6 0 8-6 2-6-2-7M12 46v-6M38 46v-6" strokeWidth="1.8" />
        <path d="M46 31q26-5 52-3M100 27q18-5 32-3" strokeWidth=".8" />
      </g>
      <path d="M6 40 4 26q0-4 5-3l5 5h22q6 0 8 4l2 8Z" />
      <circle cx="12" cy="20" r="6" />
      <circle cx="26" cy="22" r="7" />
      <circle cx="28" cy="12" r="3.6" />
      <path d="M25 10q3-8 9-4l-3 4Z" />
      <circle cx="34.5" cy="6.5" r="1.4" />
      <Reindeer x={76} y={16} />
      <Reindeer x={110} y={12} />
    </svg>
  )
}

function Reindeer({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <ellipse cx="14" cy="16" rx="10" ry="4.6" />
      <path d="M20 14q4-4 6-8l3 1q-2 5-6 10Z" />
      <ellipse cx="29.5" cy="6" rx="3.8" ry="2.3" transform="rotate(15 29.5 6)" />
      <g fill="none" stroke="currentColor" strokeLinecap="round">
        <path d="M27 4l-2-6M25.7 0l-3-1.5M29 4l1-6M29.6 0l3-1" strokeWidth="1.1" />
        <path d="M21 19l7 3 3-1M20 19l6 5M7 18l-6 3M8 19l-6 5M5 14l-3-2" strokeWidth="1.6" />
      </g>
    </g>
  )
}

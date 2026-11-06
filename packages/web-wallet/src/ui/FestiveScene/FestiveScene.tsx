import { memo, useId, useReducer, useRef, useState } from "react"
import type { CSSProperties, ReactNode } from "react"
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
  // Every animation runs on page time (--age), so the pre-boot landing hands over without a jump.
  const [age] = useState(() => performance.now() / 1000)
  return (
    <div
      className={styles.sky}
      style={
        {
          "--age": `${age}s`,
          "--art-width": ART.width,
          "--art-height": ART.height,
        } as CSSProperties
      }
      aria-hidden
    >
      <div className={styles.moon} />
      {FLAKES.map((flake, i) => (
        <span
          key={i}
          className={styles.flake}
          style={
            {
              "left": `${flake.left}%`,
              "opacity": flake.opacity,
              "animationDuration": `${flake.fall}s, ${flake.sway}s`,
              "--offset": `${flake.offset}s`,
              "--size": `${flake.size}px`,
              "--drift": `${flake.drift}px`,
            } as CSSProperties
          }
        />
      ))}
      <div className={styles.sleigh}>
        <SleighArt />
      </div>
      <div className={styles.moonlit}>
        <div className={styles.sleigh}>
          <SleighArt />
        </div>
      </div>
    </div>
  )
})

/** Degrees the nose sags with each poke that loosens it. */
const NOSE_SAG = 6

function Snowman() {
  const [{ pokes, nose, reaction, beat }, send] = useReducer(snowman, INITIAL_SNOWMAN)
  const figure = useRef<HTMLButtonElement>(null)
  const flight =
    nose === "falling" ? styles.falling : nose === "returning" ? styles.returning : undefined
  return (
    <div
      className={styles.snowman}
      style={{ "--droop": `${-NOSE_SAG * pokes}deg` } as CSSProperties}
    >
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
    </div>
  )
}

/** A joint along a limb: where it is and how thick the limb is there. */
type Joint = readonly [x: number, y: number, width: number]

/** A capsule tapering from one joint to a thinner next, wound like every other so they merge. */
function capsule([x0, y0, w0]: Joint, [x1, y1, w1]: Joint): string {
  const r0 = w0 / 2
  const r1 = w1 / 2
  const heading = Math.atan2(y1 - y0, x1 - x0)
  const spread = Math.acos((r0 - r1) / Math.hypot(x1 - x0, y1 - y0))
  const at = (x: number, y: number, r: number, angle: number) =>
    `${(x + r * Math.cos(angle)).toFixed(1)} ${(y + r * Math.sin(angle)).toFixed(1)}`
  const startLeft = at(x0, y0, r0, heading + spread)
  const endLeft = at(x1, y1, r1, heading + spread)
  const endRight = at(x1, y1, r1, heading - spread)
  const startRight = at(x0, y0, r0, heading - spread)
  return `M${startLeft}L${endLeft}A${r1} ${r1} 0 0 0 ${endRight}L${startRight}A${r0} ${r0} 0 1 0 ${startLeft}Z`
}

const limb = (joints: readonly Joint[]) =>
  joints
    .slice(1)
    .map((to, i) => capsule(joints[i], to))
    .join("")

/** One value per leg segment, hip to hoof. */
type Segments = readonly [number, number, number]

/** The values at `phase` along looping, evenly spaced keyframes, smoothed (Catmull-Rom). */
function sampleLoop(keys: readonly Segments[], phase: number): number[] {
  const at = phase * keys.length
  const i = Math.floor(at)
  const t = at - i
  const key = (step: number) => keys[(i + step + keys.length) % keys.length]
  return key(0).map((_, c) => {
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((step) => key(step)[c])
    return (
      p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)))
    )
  })
}

interface Leg {
  hip: readonly [x: number, y: number]
  lengths: Segments
  widths: readonly [number, number, number, number]
  /** Each segment's heading through a stride: degrees clockwise from forward. */
  keys: readonly Segments[]
  /** Fraction of a stride this leg is ahead of the near foreleg. */
  lead: number
}

/** Reach, sweep back, trail, tuck. */
const FORELEG: readonly Segments[] = [
  [28, 48, 18],
  [80, 112, 120],
  [112, 148, 165],
  [38, 138, 62],
]
/** Stretch back, lift, tuck under, push. */
const HIND_LEG: readonly Segments[] = [
  [160, 172, 182],
  [128, 166, 125],
  [70, 138, 62],
  [104, 128, 150],
]
const LEGS: readonly Leg[] = [
  { hip: [44, 35], lengths: [10, 7.2, 3], widths: [3.4, 2.2, 1.6, 1.4], keys: FORELEG, lead: 0 },
  {
    hip: [47, 34],
    lengths: [9.5, 7.4, 3.2],
    widths: [3.8, 2.4, 1.7, 1.5],
    keys: FORELEG,
    lead: 0.09,
  },
  {
    hip: [18, 32.5],
    lengths: [10.8, 10.6, 3.2],
    widths: [7, 2.6, 1.6, 1.4],
    keys: HIND_LEG,
    lead: 0.04,
  },
  {
    hip: [15, 31],
    lengths: [11.2, 10.1, 3.5],
    widths: [8.5, 3, 1.7, 1.5],
    keys: HIND_LEG,
    lead: 0.13,
  },
]

function pose({ hip, lengths, widths, keys, lead }: Leg, phase: number): string {
  const joints: Joint[] = [[...hip, widths[0]]]
  sampleLoop(keys, (phase + lead) % 1).forEach((heading, i) => {
    const [x, y] = joints[i]
    const angle = (heading * Math.PI) / 180
    joints.push([x + lengths[i] * Math.cos(angle), y + lengths[i] * Math.sin(angle), widths[i + 1]])
  })
  return limb(joints)
}

/** Poses per stride: one for each hold in the gait keyframes. */
const FRAMES = 16
let gait: readonly string[] | undefined
/** A reindeer's legs through one stride, built on first use: the scene is off most of the year. */
const gaitFrames = () =>
  (gait ??= Array.from({ length: FRAMES }, (_, i) =>
    LEGS.map((leg) => pose(leg, i / FRAMES)).join(""),
  ))

interface Box {
  x: number
  y: number
  width: number
  height: number
}
/** An svg's size and view of a box, one unit to a pixel, so its layers line up. */
const frame = ({ x, y, width, height }: Box) => ({
  viewBox: `${x} ${y} ${width} ${height}`,
  width,
  height,
})

/** The whole team, in the units every part below is drawn in. */
const ART: Box = { x: -50, y: -6, width: 348, height: 82 }
/** A reindeer, in its own units, with room for Rudolph's glow. */
const DEER: Box = { x: -14, y: -13, width: 88, height: 70 }
/** The part of a reindeer its legs reach, in every pose. */
const LEG_ROOM: Box = { x: -12, y: 25, width: 78, height: 32 }
/** Frames apart in the gait strip; the gap keeps a frame's neighbor out of view. */
const PITCH = LEG_ROOM.width + 4
const STRIP: Box = { ...LEG_ROOM, width: PITCH * FRAMES }

/** How far the sleigh sits below the team's top, and Santa's hand on the reins, in its units. */
const SLEIGH_Y = 24
const HAND = { x: 56, y: 25.5 }

const ARM = limb([
  [44.5, 21.5, 4.2],
  [55.5, 25.5, 2.8],
])

/** Where each reindeer runs, and how far into its stride it starts, so they don't move as one. */
const TEAM = [
  { x: 92, y: 16, lead: 0 },
  { x: 160, y: 12, lead: 0.3 },
  { x: 226, y: 8, lead: 0.62 },
]
type Place = (typeof TEAM)[number]
const RUDOLPH = TEAM[TEAM.length - 1]

/** Rudolph's nose, on the lead reindeer's muzzle. */
const MUZZLE = { x: 67.2, y: 13.8 }

/** Stardust behind the sleigh, falling away as it climbs: x, y, size and opacity. */
const TRAIL = [
  [-6, 66, 3.2, 1],
  [-15, 71, 2.6, 0.85],
  [-24, 67.5, 2.2, 0.7],
  [-33, 74, 1.8, 0.55],
  [-41, 70.5, 1.5, 0.42],
  [-48, 74.5, 1.2, 0.3],
] as const

/** Santa's sleigh and his reindeer as one silhouette, with Rudolph's nose aglow. Every part
    moves by transform alone, so the compositor runs it. */
function SleighArt() {
  const glow = useId()
  const rein = { x: HAND.x, y: HAND.y + SLEIGH_Y }
  return (
    <div className={styles.ride}>
      <div className={styles.art} style={{ width: ART.width, height: ART.height }}>
        {/* Faded as one shape, so overlapping parts don't show through each other. */}
        <div className={styles.ghost}>
          <svg className={styles.layer} {...frame(ART)}>
            <path
              d={`M${rein.x} ${rein.y}Q100 53 142 47Q176 46 210 43Q243 42 276 39`}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.1"
            />
          </svg>
          <svg
            className={`${styles.layer} ${styles.cart}`}
            {...frame(ART)}
            style={{ transformOrigin: `${rein.x - ART.x}px ${rein.y - ART.y}px` }}
          >
            <g transform={`translate(0 ${SLEIGH_Y})`}>
              <Sleigh />
            </g>
            <g className={styles.trail}>
              {TRAIL.map(([x, y, size, opacity]) => (
                <path
                  key={x}
                  opacity={opacity}
                  transform={`translate(${x} ${y}) scale(${size})`}
                  d="M0-1L.22-.22 1 0 .22.22 0 1-.22.22-1 0-.22-.22Z"
                />
              ))}
            </g>
          </svg>
          {TEAM.map((place) => (
            <Stride key={place.x} place={place}>
              <Reindeer />
            </Stride>
          ))}
        </div>
        <Stride place={RUDOLPH}>
          <svg className={styles.layer} {...frame(DEER)}>
            <defs>
              <radialGradient id={glow}>
                <stop offset="0" stopColor="#ff4d4d" stopOpacity=".75" />
                <stop offset="1" stopColor="#ff4d4d" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle cx={MUZZLE.x} cy={MUZZLE.y} r="5" fill={`url(#${glow})`} />
            <circle cx={MUZZLE.x} cy={MUZZLE.y} r="1.7" fill="#ff5a5a" />
          </svg>
        </Stride>
      </div>
    </div>
  )
}

/** A reindeer's place in the team, rising and falling with its stride. */
function Stride({ place, children }: { place: Place; children: ReactNode }) {
  return (
    <div
      className={styles.deer}
      style={
        {
          "left": place.x + DEER.x - ART.x,
          "top": place.y + DEER.y - ART.y,
          "width": DEER.width,
          "height": DEER.height,
          "--lead": place.lead,
        } as CSSProperties
      }
    >
      {children}
    </div>
  )
}

function Sleigh() {
  return (
    <>
      <path d="M11.5 39C7 30 7.5 21 13.5 17.5C14.5 14 17.5 12.5 19.5 14C20.5 12.5 23 13 23 15.5C28.5 17.5 31.5 25.5 29.5 39Z" />
      <path d="M26 39C25 27 29 19 36.5 18.2C43.5 17.6 49 23.2 49 30.5C49 34 48.6 37 48 39Z" />
      <circle cx="40.5" cy="13" r="4.6" />
      <path d="M40.8 13.6C45.8 13.4 47.6 18.4 44.6 22C41.4 22.2 38.6 19.4 38.4 15.8Z" />
      <path d="M35.6 12.4C34.6 7.6 37 4.4 41.4 4.6C45 4.8 46.6 8 46.2 12Z" />
      <path d="M37.4 5.6C33.4 3.2 29 3.8 27 8L29 8.8C30.4 6.6 33.4 6.2 37.2 7.8Z" />
      <circle cx="26.6" cy="9.2" r="2.2" />
      <path d={ARM} />
      <circle cx={HAND.x} cy={HAND.y} r="2.2" />
      <path d="M8 20C6 27 7 35 13 40C16 42 20 42.5 26 42.5L58 42.5C66 42.5 72 38 74.5 31C76 26.5 77 23.5 79.5 22.5L77.8 20.6C74 21.5 72 25 70 30C68 34 65 36.5 60 37C50 38 32 38 22 36.5C17 35.5 14 29 13.5 21C13.4 19 11 18.5 8 20Z" />
      <g fill="none" stroke="currentColor" strokeLinecap="round">
        <path
          strokeWidth="1.8"
          d="M9.5 19.5C7 15.5 2.5 16.5 2.8 20.5C3 23 6 23.8 7 21.8M78.6 21.5C82 20.3 84.5 23 83.3 25.8C82.3 28 79.1 27.6 79.3 25.4M2 50.5C.5 50.5-.5 49 .5 47.8M2 50.5L66 50.5C75 50.5 81 47 81.5 42C82 38.5 78.5 37 76.5 39C75 41 77 43 78.5 42"
        />
        <path
          strokeWidth="1.6"
          d="M20 42C19 45.5 17 47.5 16 50.5M52 42C52.5 45.5 54 47.5 55 50.5"
        />
        <path strokeWidth="1.4" d="M17 15L17 9C17 6.5 20.5 6.5 20.5 9" />
      </g>
    </>
  )
}

/** The body over a strip of leg poses, which the compositor steps through. */
function Reindeer() {
  return (
    <>
      <div
        className={styles.legs}
        style={{
          left: LEG_ROOM.x - DEER.x,
          top: LEG_ROOM.y - DEER.y,
          width: LEG_ROOM.width,
          height: LEG_ROOM.height,
        }}
      >
        <svg className={styles.gait} {...frame(STRIP)}>
          {gaitFrames().map((legs, i) => (
            <path key={i} transform={`translate(${i * PITCH} 0)`} d={legs} />
          ))}
        </svg>
      </div>
      <svg className={styles.layer} {...frame(DEER)}>
        <path d="M7.5 30C8 25.5 13 23.5 20 23.8C28 24.2 37 22.6 44 22.2C49 22 52.5 25 52 29.5C51.5 33.5 48.5 36.5 44 37C38 37.6 32 36 26 35C20 34.2 16 36.5 12 36C8.8 35.5 7.2 33.2 7.5 30Z" />
        <path d="M41 24C44.5 18 48.5 13 51.5 9.5L57 13C55 17 52 23 49.5 31Z" />
        <path d="M50.5 10C52 6.8 56 6 59.5 7.5C62.5 8.8 65.5 10.6 67 12.5C68 13.8 67.2 15.4 65.4 15.4C62.4 15.6 59.6 15.2 57.4 14.4C54 13.4 51.4 12.6 50.5 10Z" />
        <path d="M51.8 8.8C49 6.2 46.6 6 45 6.6C46.6 8.6 48.8 9.8 52 10.4Z" />
        <path d="M8.8 27.6C6.6 25.6 4.8 24.6 3.2 24.8C3.8 27 5.6 29.2 8 30.4Z" />
        <g fill="none" stroke="currentColor" strokeLinecap="round">
          <path strokeWidth="1.5" d="M53.5 7.5C51.5 3 48-1.5 44-4C42-5.3 40.5-6.5 39.5-8.5" />
          <path
            strokeWidth="1.1"
            d="M51.2 3.2C52.6.6 53.2-2.2 52.8-5M48.2-.6C49.2-3.4 49.4-6.4 48.6-9M44.8-3.5C45.4-6.2 45.2-8.6 44.2-11M53 5.6C55.2 5 56.8 3.8 57.6 2"
          />
          <path
            strokeWidth="1.2"
            d="M55.5 7.2C54.5 3 52.5-1 49.5-4M53.6 1.6C55.6-.4 56.6-2.8 56.6-5.4M51.2-2.2C52.4-4.6 52.8-7 52.4-9.6"
          />
        </g>
      </svg>
    </>
  )
}

const INK = "#232338"
const COAL = "#262632"
/** Ribbing and folds in the knit. */
const KNIT_LINE = "#b3c4e2"

/** Drawn in the stage's 160×150 coordinates; the figure's box starts at x 56. */
function SnowmanArt({ nose, gasp }: { nose: boolean; gasp: boolean }) {
  const id = useId()
  const snow = `url(#${id}snow)`
  const knit = `url(#${id}knit)`
  return (
    <svg viewBox="56 0 100 150" width="100" height="150" aria-hidden>
      <defs>
        <radialGradient id={`${id}snow`} cx="38%" cy="30%" r="75%">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset=".42" stopColor="#eef4fc" />
          <stop offset=".75" stopColor="#b4cdee" />
          <stop offset="1" stopColor="#86aadf" />
        </radialGradient>
        <radialGradient id={`${id}knit`} cx="35%" cy="25%" r="85%">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset=".6" stopColor="#f3f6fc" />
          <stop offset="1" stopColor="#c7d6ef" />
        </radialGradient>
      </defs>
      <g stroke={INK} strokeWidth="1.1" fill={snow}>
        <ellipse cx="106" cy="110" rx="40.5" ry="37" />
        <ellipse cx="71" cy="100" rx="7.6" ry="10.4" transform="rotate(-18 71 100)" />
        <g className={styles.wave}>
          <ellipse cx="135" cy="99.5" rx="10.6" ry="13.6" transform="rotate(28 135 99.5)" />
        </g>
      </g>
      <g fill={COAL}>
        <circle cx="90.8" cy="104" r="4" />
        <circle cx="91" cy="117.4" r="4" />
      </g>
      <g fill="#fff" opacity=".35">
        <circle cx="89.6" cy="102.6" r="1.2" />
        <circle cx="89.8" cy="116" r="1.2" />
      </g>
      <ellipse cx="108.8" cy="58" rx="30.5" ry="22.5" fill={snow} stroke={INK} strokeWidth="1.1" />
      <g fill="#ff8aa0" opacity=".55">
        <ellipse cx="82.6" cy="61.4" rx="4.2" ry="3.2" />
        <ellipse cx="117.4" cy="65" rx="4.6" ry="3.4" />
      </g>
      <g className={styles.eyes} fill={COAL}>
        <ellipse cx="88.4" cy="56" rx="2.2" ry="2.7" />
        <ellipse cx="112.2" cy="60" rx="2.2" ry="2.7" />
      </g>
      <g stroke={INK} fill="none" strokeLinecap="round">
        <path strokeWidth=".9" d="M85.6 50.8Q88 49.2 90.6 50.4M111.6 53.4Q114.4 52.8 116.4 55" />
        {gasp ? (
          <ellipse cx="98.4" cy="68.6" rx="2" ry="2.5" fill={COAL} stroke="none" />
        ) : (
          <path strokeWidth="1.2" d="M92.4 66.6Q97.6 72 104.4 67.6" />
        )}
      </g>
      {nose && (
        <g className={styles.nose}>
          <CarrotPaths />
        </g>
      )}
      <g stroke={INK} strokeWidth="1.1" strokeLinejoin="round" fill={knit}>
        <path d="M100.6 84.6C107 86.4 114 87 120.4 86.4C121.8 97 123 107.6 124.4 118.4C117.8 119.8 111 120.6 104.2 120.8C103.4 108.6 102.2 96.6 100.6 84.6Z" />
        <path d="M78 73.5C87 77.5 97 79 106 79C116 79 127 77 136 72.8C139 76.5 139.2 82 136.6 86.4C127 91 116 93 106 93.2C95 93.4 86 91 79.4 87.6C76.4 83.6 76 77.8 78 73.5Z" />
      </g>
      <g fill="none" strokeLinecap="round">
        <path
          stroke={INK}
          strokeWidth=".8"
          d="M106 121.2L106.3 125.8M109 121L109.2 125.6M112 120.7L112.1 125.3M115 120.4L115.1 125M118 120L118 124.6M121 119.5L121 124.1"
        />
        <path
          stroke={KNIT_LINE}
          strokeWidth=".9"
          d="M86.4 79.6C88.2 83 88.6 86.8 87.8 90.4M125.4 78.6C126.6 82 126.6 85.6 125.8 89.2M112 94.4C112.9 102.4 113.5 110.4 113.8 118.6"
        />
      </g>
      <g className={styles.hat} stroke={INK} strokeWidth="1.1" strokeLinejoin="round" fill={knit}>
        <path d="M81 36C82 24 92 16 106 15.6C121 15.2 134 24 138.4 42Z" />
        <path d="M78.6 36.2C79 34 80.6 33 83 32.6C98 30 120 33 136 38.6C138.8 39.6 140.4 41.4 140.4 44V56C140.4 58.6 138.6 59.8 136.2 58.6C121 51 99 47.6 82 48.6C79.6 48.8 78.2 47.4 78.2 45.2Z" />
        <path
          stroke={KNIT_LINE}
          strokeWidth=".9"
          strokeLinecap="round"
          d="M85 33.4L84.6 47.8M91.6 32.6L91.3 47.4M98.2 32.3L98.1 47.4M104.8 32.5L104.9 47.8M111.4 33.1L111.6 48.6M118 34.2L118.4 49.8M124.6 35.6L125.1 51.8M131 37.3L131.6 54.4"
        />
        <path d="M132 3.4C134.4 2.8 136.2 4.6 136.4 6.4C138.6 6.4 140.4 8.6 139.6 10.6C141.6 11.6 142 14.6 140.2 16C141.2 18 140 20.6 137.6 20.8C137 23 134.4 24 132.6 22.8C131 24.4 128.2 24 127.4 22C125.2 22.2 123.4 20 124.2 18C122.2 16.8 122.2 13.8 124 12.6C123.2 10.4 124.6 8.2 127 8.2C127.2 5.8 129.8 4.4 132 3.4Z" />
      </g>
      <path
        d="M68 150C69 146 73 143.4 78 143.6C81 141.4 86 141.2 89 143C93 141.6 98 142 100.4 144.4C104 142.6 110 142.8 112.6 145C116 143 122 143.2 124.6 145.6C128 144 134 144.6 136 147.4C138 148 139 149 139 150Z"
        fill="#eaf1fb"
      />
      <path
        d="M78 143.6C80 144 81.6 145 82.4 146.4M100.4 144.4C102 145 103 146 103.4 147.4M124.6 145.6C126.2 146 127.4 147 127.8 148.2"
        stroke={INK}
        strokeWidth=".8"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** The snowbank under the snowman, which also catches his nose. */
function SnowDrift() {
  const fade = useId()
  const shadow = useId()
  return (
    <svg className={styles.drift} viewBox="0 0 160 150" width="160" height="150" aria-hidden>
      <defs>
        <linearGradient id={fade}>
          <stop offset="0" stopColor="#eef4fc" stopOpacity="0" />
          <stop offset=".3" stopColor="#eef4fc" stopOpacity=".9" />
          <stop offset="1" stopColor="#f4f8fe" />
        </linearGradient>
        <radialGradient id={shadow}>
          <stop offset="0" stopColor="#7d9fd6" stopOpacity=".7" />
          <stop offset="1" stopColor="#7d9fd6" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path
        d="M0 150C10 146 22 142 34 141C42 140.4 48 141.6 55 140.4C63 139 70 137.4 80 137.8C96 138.4 120 137.6 140 138.6C148 139 155 139.6 160 140.4V150Z"
        fill={`url(#${fade})`}
      />
      <ellipse cx="106" cy="145" rx="44" ry="5" fill={`url(#${shadow})`} />
    </svg>
  )
}

function CarrotArt() {
  return (
    <svg viewBox="0 0 19 8" width="19" height="8" overflow="visible" aria-hidden>
      <CarrotPaths />
    </svg>
  )
}

function CarrotPaths() {
  return (
    <>
      <path
        d="M17 .8C18.2 2.6 18.2 5.4 17 7.2L2.2 5.3C.4 5 .4 3 2.2 2.7Z"
        fill="#f7a01e"
        stroke={INK}
        strokeWidth=".9"
        strokeLinejoin="round"
      />
      <path d="M16.6 5.6L3 4.6C5 3.6 10 3.6 16.8 3.8Z" fill="#ffc35a" opacity=".7" />
    </>
  )
}

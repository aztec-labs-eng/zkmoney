/**
 * Which mock rail the page runs: `?earnMock=fast,stalled` names a speed and any number of scripts.
 * The profile is latched to sessionStorage on first read, as `demoFlag.ts` latches `?demo`: in-app
 * navigation drops the query string, and a re-parse per render would switch the profile under the
 * user's feet. `?earnMock=off` clears the latch. Plain code on purpose: the flag ships in staging
 * builds, so nothing here reads `isDemoMode()` or `import.meta.env.DEV`.
 */
import type { EarnMockProfile, EarnMockScript, EarnMockSpeed } from "@obsidion/front-core"

export const EARN_MOCK_QUERY_PARAM = "earnMock"
export const EARN_MOCK_SESSION_KEY = "webwallet.earnMock"

/** Exhaustive by construction: a speed or script the port adds or drops fails to typecheck here. */
const SPEED_WORDS: Record<EarnMockSpeed, true> = { realistic: true, fast: true, instant: true }
const SCRIPT_WORDS: Record<EarnMockScript, true> = {
  "stalled": true,
  "stuck-escrow": true,
  "sky-paused": true,
  "cap": true,
  "fail": true,
  "frozen": true,
  "reorg": true,
  "seeded": true,
  "figma": true,
}

export const EARN_MOCK_SPEEDS = Object.keys(SPEED_WORDS) as readonly EarnMockSpeed[]
export const EARN_MOCK_SCRIPTS = Object.keys(SCRIPT_WORDS) as readonly EarnMockScript[]
export const EARN_MOCK_DEFAULT_SPEED: EarnMockSpeed = "realistic"

const isSpeed = (word: string): word is EarnMockSpeed => word in SPEED_WORDS
const isScript = (word: string): word is EarnMockScript => word in SCRIPT_WORDS

/** Realistic timing, nothing scripted: what a bare `?earnMock` and a page with no latch run. */
export function defaultEarnMockProfile(): EarnMockProfile {
  return { speed: EARN_MOCK_DEFAULT_SPEED, scripts: new Set() }
}

/**
 * `"fast,stalled"` to a profile. Words are trimmed and case-insensitive; the last speed word wins;
 * an unknown word is dropped with a warning rather than refusing the rest. An empty string is the
 * default profile.
 */
export function parseEarnMockProfile(text: string): EarnMockProfile {
  let speed = EARN_MOCK_DEFAULT_SPEED
  const scripts = new Set<EarnMockScript>()
  for (const raw of text.split(",")) {
    const normalized = raw.trim().toLowerCase()
    const word = normalized === "stuck-sweep" ? "stuck-escrow" : normalized
    if (!word) continue
    if (isSpeed(word)) speed = word
    else if (isScript(word)) scripts.add(word)
    else {
      console.warn(
        `[earnMock] unknown word "${word}" — expected ` +
          [...EARN_MOCK_SPEEDS, ...EARN_MOCK_SCRIPTS].join(" | "),
      )
    }
  }
  return { speed, scripts }
}

/** The inverse: the speed first, then the scripts in declared order, as a `?earnMock=` value. */
export function formatEarnMockProfile(profile: EarnMockProfile): string {
  return [profile.speed, ...EARN_MOCK_SCRIPTS.filter((s) => profile.scripts.has(s))].join(",")
}

let latched: EarnMockProfile | undefined

function session(): Storage | undefined {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

function resolve(): EarnMockProfile {
  const param =
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get(EARN_MOCK_QUERY_PARAM)
  if (param === "off") {
    session()?.removeItem(EARN_MOCK_SESSION_KEY)
    return defaultEarnMockProfile()
  }
  // The URL wins over the latch, so a new link changes the profile without an `off` first.
  const text = param ?? session()?.getItem(EARN_MOCK_SESSION_KEY) ?? null
  if (text === null) return defaultEarnMockProfile()
  const profile = parseEarnMockProfile(text)
  session()?.setItem(EARN_MOCK_SESSION_KEY, formatEarnMockProfile(profile))
  return profile
}

/** The page's profile: read from the URL or the session once, then latched. */
export function readEarnMockProfile(): EarnMockProfile {
  latched ??= resolve()
  return latched
}

/** The panel's writes. The latch and the session key follow, so a reload keeps the choice. */
export function writeEarnMockProfile(profile: EarnMockProfile): void {
  latched = { speed: profile.speed, scripts: new Set(profile.scripts) }
  session()?.setItem(EARN_MOCK_SESSION_KEY, formatEarnMockProfile(latched))
}

/** Test seam: drops the latch so a suite can exercise more than one URL. */
export function resetEarnMockProfileForTests(): void {
  latched = undefined
}

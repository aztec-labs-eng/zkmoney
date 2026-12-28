import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { PROTOCOL, type WalletState } from "../engineClient/engineClient.ts"
import { screenFor } from "../screen/screen.ts"
import type { WayIn } from "../wayIn/wayIn.ts"

/**
 * How long the app waits for the page's first state before it says the wallet didn't start: the
 * native module's own wait for the page to load, after which a sign-in fails as not ready.
 */
export const START_LIMIT_MS = 120_000

/** Android System WebView's page in Google Play: the Play app's link, then the web's. */
export const WEBVIEW_PLAY = {
  app: "market://details?id=com.google.android.webview",
  web: "https://play.google.com/store/apps/details?id=com.google.android.webview",
}

/** The native module's names for a start it refused that only an update fixes. */
const WEBVIEW_OUTDATED = "WalletEngineWebViewOutdated"
const PAGE_MISSING = "WalletEnginePageMissing"

/** What blocks the app until it clears, which a full screen says in the app's place. */
export type Blocked =
  /**
   * The wallet didn't start: its boot failed, and the page tries again by itself. `failure` is the
   * boot's, which Report sends while the page that holds it runs. `trying` while a try runs behind
   * the screen.
   */
  | { kind: "notStarted"; failure?: EngineFailure; trying: boolean }
  /**
   * No page started: the native module refused to start it, or it posted no state in time. Nothing
   * tries again until the person does. `trying` while a new start may still bring a state.
   */
  | { kind: "noPage"; trying: boolean }
  /** The boot can't reach the network. */
  | { kind: "offline"; trying: boolean }
  /** Android's System WebView is too old to run the wallet page. */
  | { kind: "webView" }
  /**
   * The build can't run its own page: it was built without it, or with one of another protocol.
   * `detail` says which, for a development build.
   */
  | { kind: "build"; detail: string }

/** Why the boot is in trouble, which holds its screen while the page tries again. */
export type BootTrouble = { kind: "offline" } | { kind: "failed"; failure: EngineFailure }

/**
 * The boot's trouble once the way in stands at `way`. It starts at the first failed try, holds
 * while the page tries again, which posts the wallet loading, and ends once a boot succeeds. The
 * same object comes back while nothing changed.
 */
export function troubleAfter(last: BootTrouble | undefined, way: WayIn): BootTrouble | undefined {
  if (way.boot === "done") return undefined
  if (way.boot === "offline") return last?.kind === "offline" ? last : { kind: "offline" }
  const failure = way.boot === "retrying" ? way.bootFailure : undefined
  if (!failure || (last?.kind === "failed" && last.failure === failure)) return last
  return { kind: "failed", failure }
}

/** The native module's refusal of a start: its name for the error, and its words. */
export interface Refusal {
  name: string
  detail: string
}

/** The app's starts of the page, and the last one that missed. */
export interface Launch {
  /** Counts the starts: the launch's, then one more for each Try again. */
  tries: number
  /** The last try whose start the native module took. */
  took?: number
  /**
   * The try that started no page: the native module refused it, or it posted no state within
   * `START_LIMIT_MS`. It stays through a later try, until that one misses too or a state comes.
   */
  missed?: { at: number; refused?: Refusal }
}

export const FIRST_LAUNCH: Launch = { tries: 0 }

/** The launch once try `at` missed. A later try, or a miss `at` already had, leaves it. */
export function missedAt(launch: Launch, at: number, refused?: Refusal): Launch {
  if (launch.tries !== at || launch.missed?.at === at) return launch
  return { tries: at, missed: { at, ...(refused && { refused }) } }
}

/** The launch once the native module took try `at`'s start. A later try leaves it. */
export function tookAt(launch: Launch, at: number): Launch {
  return launch.tries !== at || launch.took === at ? launch : { ...launch, took: at }
}

/**
 * What blocks the app, from the page's state, the app's starts of the page and the boot's trouble:
 * a page of another protocol, then a page that never started, then a boot in trouble. A boot in
 * trouble shows from its first failed try: the next one waits for a backoff of 2 seconds or more,
 * and the way in can't go on meanwhile.
 */
export function blockedFor(
  state: WalletState | undefined,
  launch: Launch,
  trouble: BootTrouble | undefined,
  way: WayIn,
): Blocked | undefined {
  const screen = screenFor(state)
  if (screen.name === "outdated") {
    return {
      kind: "build",
      detail: `page protocol ${String(screen.protocol)}, app protocol ${PROTOCOL}`,
    }
  }
  const { missed: miss } = launch
  if (!state && miss) {
    if (miss.refused?.name === WEBVIEW_OUTDATED) return { kind: "webView" }
    if (miss.refused?.name === PAGE_MISSING) return { kind: "build", detail: miss.refused.detail }
    // A start the native module took after a refusal loads the page, so it spins until a state or
    // its own miss comes. After a timeout the page already runs, and a new start reloads nothing.
    const loading = !!miss.refused || launch.took !== launch.tries
    return { kind: "noPage", trying: miss.at !== launch.tries && loading }
  }
  const trying = way.boot === "running"
  if (trouble?.kind === "offline") return { kind: "offline", trying }
  if (trouble) return { kind: "notStarted", ...(state && { failure: trouble.failure }), trying }
  return undefined
}

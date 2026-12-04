/** The stores the app ships in, by React Native's name for each platform. */
export type StorePlatform = "ios" | "android"

/** What `app.config.ts` gives the build for its check, in `extra.appUpdate`. */
export interface AppUpdateConfig {
  /** zkmoney-api's minimum versions, on the build's own tier. */
  minimumVersionUrl: string
  /** The build's own page in each platform's store, which the Update screen opens. */
  stores: Record<StorePlatform, string>
}

/** How long a check waits for zkmoney-api before it gives up, and so blocks nothing. */
export const CHECK_TIMEOUT_MS = 3_000

/** How long after an answer a return to the foreground asks again, while nothing blocks. */
export const CHECK_INTERVAL_MS = 15 * 60_000

/** `<major>.<minor>.<patch>`, then `+<build>` when it names a build, as the app reports its version. */
const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:\+(\d{1,16}))?$/

/** The version the app reports in its analytics and error reports: `0.1.0+202612031200`. */
export function installedVersion(app: { version: string; build: string }): string {
  return app.build ? `${app.version}+${app.build}` : app.version
}

/** Orders two runs of digits by the whole numbers they write, at any length. */
function compareDigits(a: string, b: string): number {
  const x = a.replace(/^0+(?=\d)/, "")
  const y = b.replace(/^0+(?=\d)/, "")
  return x.length - y.length || (x < y ? -1 : x > y ? 1 : 0)
}

/**
 * Whether `installed` is older than `minimum`: a lower release, or the same release with a lower
 * build number. The build numbers count only when both name one, so a bare minimum such as `1.2.0`
 * compares releases alone. Either one unreadable: not older.
 */
export function isOlder(installed: string, minimum: string): boolean {
  const have = VERSION.exec(installed)
  const need = VERSION.exec(minimum)
  if (!have || !need) return false
  for (const part of [1, 2, 3]) {
    const order = compareDigits(have[part], need[part])
    if (order) return order < 0
  }
  return have[4] !== undefined && need[4] !== undefined && compareDigits(have[4], need[4]) < 0
}

/** The platform's minimum in zkmoney-api's answer, or undefined when it names none or has another shape. */
export function minimumIn(answer: unknown, platform: StorePlatform): string | undefined {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return undefined
  const minimum = (answer as Record<string, unknown>)[platform]
  return typeof minimum === "string" ? minimum : undefined
}

/** The response of a fetch, as far as the check reads it. */
interface Answer {
  ok: boolean
  status: number
  json(): Promise<unknown>
}

export interface AppUpdateDeps {
  /** The build's minimum-version URL. Without one, as in a build with no config, nothing is checked. */
  url: string | undefined
  platform: StorePlatform
  /** The running build, as `installedVersion` writes it. */
  installed: string
  fetch(
    url: string,
    init: { signal: AbortSignal; headers: Record<string, string> },
  ): Promise<Answer>
  now(): number
  /** {@link CHECK_TIMEOUT_MS}, unless a test needs it shorter. */
  timeoutMs?: number
}

/** Whether the app must be updated before it goes on, as the app's root reads it. */
export interface AppUpdate {
  /** For `useSyncExternalStore`. */
  get(): boolean
  subscribe(listener: () => void): () => void
  /**
   * Asks zkmoney-api for the platform's minimum. It skips while a check runs, and within
   * {@link CHECK_INTERVAL_MS} of the last answer unless the app is blocked, so a lowered minimum lets a
   * blocked app in on its next return to the foreground. It settles when the check ends and never
   * throws.
   */
  check(): Promise<void>
}

/**
 * The mandatory update check. Only a clear answer changes what it says: an answer whose minimum is
 * newer than the running build blocks, and any other answer, a lowered minimum included, lets the
 * app in. A failed, slow or refused request, and an answer that isn't JSON, change nothing, so on
 * its own a failing check never blocks the app.
 */
export function createAppUpdate(deps: AppUpdateDeps): AppUpdate {
  let blocked = false
  let answeredAt: number | undefined
  let running = false
  const listeners = new Set<() => void>()

  /** zkmoney-api's answer, or a rejection after `timeoutMs` whatever the request does. */
  function ask(url: string): Promise<unknown> {
    const abort = new AbortController()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        abort.abort()
        reject(new Error("timed out"))
      }, deps.timeoutMs ?? CHECK_TIMEOUT_MS)
      deps
        .fetch(url, { signal: abort.signal, headers: { accept: "application/json" } })
        .then((answer) => {
          if (!answer.ok) throw new Error(`HTTP ${answer.status}`)
          return answer.json()
        })
        .then(resolve, reject)
        .finally(() => clearTimeout(timer))
    })
  }

  return {
    get: () => blocked,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    async check() {
      const { url } = deps
      if (!url || running) return
      if (!blocked && answeredAt !== undefined && deps.now() - answeredAt < CHECK_INTERVAL_MS)
        return
      running = true
      try {
        const minimum = minimumIn(await ask(url), deps.platform)
        answeredAt = deps.now()
        const next = minimum !== undefined && isOlder(deps.installed, minimum)
        if (next === blocked) return
        blocked = next
        for (const listener of listeners) listener()
      } catch {
        // Unreachable, slow, refused or not JSON: this check is ignored.
      } finally {
        running = false
      }
    },
  }
}

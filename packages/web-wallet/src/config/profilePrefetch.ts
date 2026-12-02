import { featuresUrlOf } from "@obsidion/config-client/features-url"
import { bestEffort } from "@obsidion/core/errors"

type Prefetched = { response: Promise<Response>; controller: AbortController }
type Started = Record<string, Prefetched | undefined>

/** The requests the page's HTML started (`bootPrefetch.ts`), taken once. */
function takeHtmlPrefetch(): Started | undefined {
  const page = globalThis as { __profilePrefetch?: Started }
  const started = page.__profilePrefetch
  delete page.__profilePrefetch
  return started
}

/**
 * Requests the config profile and its features document as the page starts instead of once the
 * wallet chunk has loaded and run: the first screen waits on both. A request the page's HTML
 * already started is taken over instead. Not on a desktop build, whose launcher may point the boot
 * at another profile. Returns the `fetch` whose first request for each takes its prefetched
 * response, and its abort.
 */
export function prefetchProfile(
  env: Record<string, string | undefined> = import.meta.env,
  started: Started | undefined = takeHtmlPrefetch(),
): typeof fetch | undefined {
  const url = env.VITE_CONFIG_PROFILE_URL
  if (!url || env.VITE_DESKTOP_BUILD === "true") return undefined
  const prefetched = new Map<string, Prefetched>()
  for (const target of [url, featuresUrlOf(url)]) {
    if (!target) continue
    prefetched.set(target, started?.[target] ?? request(target))
  }
  return (input, init) => {
    const asked = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const held = prefetched.get(asked)
    if (!held) return fetch(input, init)
    prefetched.delete(asked)
    const signal = init?.signal
    if (signal?.aborted) held.controller.abort(signal.reason)
    else
      signal?.addEventListener("abort", () => held.controller.abort(signal.reason), { once: true })
    return held.response
  }
}

function request(target: string): Prefetched {
  const controller = new AbortController()
  // As the config client asks for it.
  const response = fetch(target, {
    headers: { accept: "application/json" },
    signal: controller.signal,
  })
  void bestEffort("unknown", response)
  return { response, controller }
}

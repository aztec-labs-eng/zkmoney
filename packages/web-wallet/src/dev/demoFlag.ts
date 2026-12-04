/**
 * Dev-only demo mode: `?demo=<scenario>` seeds fixture data so the whole UI can be viewed and
 * navigated with no Aztec node, no L1 chain and no passkey. Everything heavy lives in the rest of
 * `src/dev/`, reached only through a dynamic import in `walletBoot.tsx`; this module is a leaf so the
 * handful of production gates can import it without pulling fixtures into the bundle.
 *
 * `import.meta.env.DEV` is a build-time literal, so a production build compiles every branch
 * guarded here to `false` and drops the demo chunk entirely.
 */

import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import { createContext, useContext } from "react"
import { tabStash } from "../platform/storage/tabStash"
import scenarios from "./demoScenarios.json"

export type DemoScenario = keyof typeof scenarios
export const DEMO_SCENARIOS = /* @__PURE__ */ Object.keys(scenarios) as DemoScenario[]

/** What a bare `?demo` picks. */
export const DEMO_DEFAULT_SCENARIO: DemoScenario = "recovery"

const SESSION_KEY = "webwallet.demo"

function isScenario(value: string | null): value is DemoScenario {
  return DEMO_SCENARIOS.includes(value as DemoScenario)
}

/** The tab's stash; none where the browser refuses it. */
function session(): typeof tabStash | undefined {
  return bestEffortSync(
    "storage.unavailable",
    () => (window.sessionStorage ? tabStash : undefined),
    undefined,
  )
}

function resolve(): DemoScenario | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null
  const param = new URLSearchParams(window.location.search).get("demo")
  if (param === "off") {
    session()?.remove(SESSION_KEY)
    return null
  }
  const requested =
    param === "" ? DEMO_DEFAULT_SCENARIO : param ?? session()?.get(SESSION_KEY) ?? null
  if (requested !== null && !isScenario(requested)) {
    console.warn(
      `[demo] unknown scenario "${requested}" — expected ${DEMO_SCENARIOS.join(" | ")}; ` +
        "booting the real app instead",
    )
    return null
  }
  if (requested) session()?.set(SESSION_KEY, requested)
  return requested
}

/** The page's demo switch. The wallet's entry builds one, and the root and the Page hold it. */
export interface DemoMode {
  /** The scenario this page seeds, or null when it runs the real app. */
  scenario(): DemoScenario | null
  /** Read at each use: a seed that refuses this origin switches the page to the real app. */
  active(): boolean
  /** Seeding refusal seam: this origin holds a real wallet — boot the real app instead. */
  disable(): void
  /** True the first time a demo fixture asks for `key` on this page: one that fails once, then answers. */
  firstTime(key: string): boolean
}

/**
 * The scenario is latched on first read and mirrored into sessionStorage: in-app navigation drops
 * the query string, so re-parsing per render would switch demo mode off under the user's feet.
 * `?demo=off` clears the latch.
 */
export function createDemoMode(): DemoMode {
  let latched: DemoScenario | null | undefined
  const asked = new Set<string>()
  const scenario = () => {
    if (latched === undefined) latched = resolve()
    return latched
  }
  return {
    scenario,
    active: () => scenario() !== null,
    disable() {
      latched = null
      session()?.remove(SESSION_KEY)
    },
    firstTime(key) {
      if (asked.has(key)) return false
      asked.add(key)
      return true
    },
  }
}

/** The wallet's entry provides its `DemoMode` to every view under it. */
export const DemoModeContext = createContext<DemoMode | null>(null)

export function useDemoMode(): DemoMode {
  const demo = useContext(DemoModeContext)
  if (!demo) throw new WalletError("invariant", "A view rendered outside the wallet's demo mode")
  return demo
}

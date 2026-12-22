import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import { createContext, useContext } from "react"
import { tabStash } from "../platform/storage/tabStash"
import scenarios from "./demoScenarios.json"

export type DemoScenario = keyof typeof scenarios
export const DEMO_SCENARIOS = /* @__PURE__ */ Object.keys(scenarios) as DemoScenario[]

export const DEMO_DEFAULT_SCENARIO: DemoScenario = "recovery"

const SESSION_KEY = "webwallet.demo"

function isScenario(value: string | null): value is DemoScenario {
  return DEMO_SCENARIOS.includes(value as DemoScenario)
}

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

export interface DemoMode {
  scenario(): DemoScenario | null
  active(): boolean
  disable(): void
  firstTime(key: string): boolean
}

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

export const DemoModeContext = createContext<DemoMode | null>(null)

export function useDemoMode(): DemoMode {
  const demo = useContext(DemoModeContext)
  if (!demo) throw new WalletError("invariant", "A view rendered outside the wallet's demo mode")
  return demo
}

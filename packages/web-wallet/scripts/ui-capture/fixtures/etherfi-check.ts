import { useEffect, useState } from "react"
import * as actual from "../../../src/features/withdraw/etherfiCheck"
import type {
  EtherfiAddressVerdict,
  EtherfiCheckDeps,
} from "../../../src/features/withdraw/etherfiCheck"
import { isDemoMode } from "../../../src/dev/demoFlag"
export * from "../../../src/features/withdraw/etherfiCheck"

const KEY = "ui-capture.etherfi-fixture"
const VERDICTS = ["confirmed", "rejected"] as const
type EtherfiFixture = (typeof VERDICTS)[number]

/**
 * `?etherfiFixture=confirmed|rejected`: what ether.fi's mainnet top-up factory answers for a
 * pasted address. The real client dials a public RPC, which the capture guard blocks, so without
 * the flag the verdict can only ever land `unknown`. Latched like `flowFixture`; `off` clears it.
 */
export function etherfiFixture(): EtherfiFixture | null {
  if (!isDemoMode()) return null
  const requested = new URLSearchParams(location.search).get("etherfiFixture")
  if (requested === "off") {
    sessionStorage.removeItem(KEY)
    return null
  }
  const value = requested ?? sessionStorage.getItem(KEY)
  if (value === null) return null
  if (!VERDICTS.includes(value as EtherfiFixture))
    throw new Error(`Unknown etherfi fixture: ${value}`)
  sessionStorage.setItem(KEY, value)
  return value as EtherfiFixture
}

/** The factory stand-in on both chains: every read answers the fixture's verdict. */
const fixtureReader = (answer: boolean): EtherfiCheckDeps["mainnet"] => ({
  readContract: (async () => answer) as EtherfiCheckDeps["mainnet"]["readContract"],
})

/**
 * The screen's verdict hook, running the real `checkEtherfiAddress` against the fixture client.
 * The debounce, wait cap and stale-address rule mirror the production effect; with no flag the
 * production hook is delegated to untouched.
 */
export const useEtherfiAddressVerdict: typeof actual.useEtherfiAddressVerdict = (
  address,
  waitMs,
) => {
  const fixture = etherfiFixture()
  const real = actual.useEtherfiAddressVerdict(fixture ? null : address, waitMs)
  const [verdict, setVerdict] = useState<EtherfiAddressVerdict>({ kind: "idle" })
  useEffect(() => {
    if (!fixture) return
    if (!address) {
      setVerdict({ kind: "idle" })
      return
    }
    let active = true
    setVerdict({ kind: "checking" })
    const timer = setTimeout(() => {
      actual
        .checkEtherfiAddress(address, {
          mainnet: fixtureReader(fixture === "confirmed"),
          optimism: fixtureReader(fixture === "confirmed"),
        })
        .catch((): EtherfiAddressVerdict => ({ kind: "unknown" }))
        .then((result) => {
          if (active) setVerdict(result)
        })
    }, 300)
    const cap =
      waitMs &&
      setTimeout(() => setVerdict((v) => (v.kind === "checking" ? { kind: "unknown" } : v)), waitMs)
    return () => {
      active = false
      clearTimeout(timer)
      clearTimeout(cap)
    }
  }, [fixture, address, waitMs])
  return fixture ? verdict : real
}

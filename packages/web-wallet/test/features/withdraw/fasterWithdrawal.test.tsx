/** Faster is offered only while the session's allowance covers what the flow charges with it. */
import {
  memoryStore,
  type AllowanceSnapshot,
  type FasterWithdrawal,
  type FasterWithdrawalState,
} from "@obsidion/front-core"
import { useFasterWithdrawal } from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FAST_RELEASE } from "../../../../wallet-features/test/fixtures/fastRelease"
import { useSession } from "../../../src/session/session"
import { closeTestSession, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const AZTEC = 10n ** 18n
const CHARGE = 300n * AZTEC
const OFFER: FasterWithdrawal = {
  proverTip: AZTEC / 2n,
  standardEtaSeconds: 2_700,
  tippedEtaSeconds: 900,
  worstSpeedupSeconds: 1_800,
  measured: true,
  ...FAST_RELEASE,
}

/** An account with `spendable` left of its daily 500 AZTEC. */
const left = (spendable: bigint): AllowanceSnapshot => {
  const allowance = 500n * AZTEC
  return {
    status: "ready",
    read: {
      fpcAddress: "0x1",
      railId: 1,
      payer: "0x2",
      allowance: { subscribed: true, spendable, allowance, refillPeriod: 86_400 },
    },
    state: { kind: "available", available: spendable, allowance, renews: true },
    refreshing: false,
  }
}

describe("useFasterWithdrawal", () => {
  let container: HTMLDivElement
  let root: Root
  let seen: FasterWithdrawalState

  const offered = async (allowance: AllowanceSnapshot, charge: bigint | undefined) => {
    openTestSession({
      wallet: {},
      fasterOffer: memoryStore({
        status: "ready",
        value: { offer: OFFER, quotedAt: Date.now() },
        refreshing: false,
      }).readonly,
      sponsoredAllowance: { snapshot: memoryStore(allowance).readonly, refresh: () => {} },
    })
    function Harness() {
      seen = useFasterWithdrawal(useSession(), { active: true, charge: () => charge })
      return null
    }
    await act(async () => root.render(<Harness />))
    return seen.offer
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    root = pageRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    closeTestSession()
    vi.useRealTimers()
  })

  it.each([
    ["an allowance that covers its charge to the last unit", left(CHARGE), CHARGE, OFFER],
    ["no allowance one unit short of it", left(CHARGE - 1n), CHARGE, undefined],
    ["an allowance that did not read", { status: "unavailable", error: 1 }, CHARGE, OFFER],
    ["any allowance while the charge is unknown", left(0n), undefined, OFFER],
  ] as const)("offers Faster to %s", async (_, allowance, charge, offer) => {
    expect(await offered(allowance, charge)).toBe(offer)
  })

  it("loads until the allowance is read, and offers Faster when 15 s bring no answer", async () => {
    vi.useFakeTimers()
    await offered({ status: "loading" }, CHARGE)
    expect(seen).toMatchObject({ offer: undefined, loading: true })
    // The page's clock shows whole seconds.
    await act(async () => vi.advanceTimersByTimeAsync(16_000))
    expect(seen).toMatchObject({ offer: OFFER, loading: false })
  })
})

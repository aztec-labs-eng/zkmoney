import { describe, expect, it } from "vitest"
import {
  createPeerCashOuts,
  loadRecords,
  memoryBackend,
  openDatabase,
  type PeerCash,
  type Service,
} from "@obsidion/front-core"
import { openPeerCashFlow } from "../../../src/features/withdraw/WithdrawPeerScreen/peerCashFlow"
import type { SipaKeys } from "../../../src/features/deposit/sipaRail"

const SALE = { platform: "revolut", currency: "EUR", payee: "alice" }
const KEYS = {
  ready: async () => ({ msk: { toString: () => `0x${"11".repeat(32)}` } }),
} as unknown as Service<SipaKeys>

/** The SDK's error shape. */
const cashError = (code: string) =>
  Object.assign(new Error("no"), { code, retryable: false, remediation: "fix it" })

function world(checkSale: PeerCash["checkSale"] = async () => {}) {
  const cashOuts = createPeerCashOuts({
    db: openDatabase(memoryBackend(new Map())).scoped("t."),
    now: () => 1,
  })
  const flow = openPeerCashFlow({
    cashOuts,
    keys: KEYS,
    peerCash: async () => ({ checkSale } as unknown as PeerCash),
    hasCashOuts: false,
  })
  flow.start(new AbortController().signal)
  return { flow, records: () => loadRecords(cashOuts.view) }
}

describe("openPeerCashFlow", () => {
  it("saves the cash-out only after Peer accepts the sale, then opens its withdrawal", async () => {
    const { flow, records } = world()
    await flow.sell(SALE, 20_000_000n)
    expect(flow.state.get()).toMatchObject({ view: "withdraw", index: 0, busy: false })
    expect(flow.state.get().address).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect((await records()).map((r) => r.amount)).toEqual(["20000000"])
  })

  it("saves nothing and stays on the form when Peer rejects the payee", async () => {
    const { flow, records } = world(() => Promise.reject(cashError("PAYEE_VERIFICATION_REQUIRED")))
    await flow.sell(SALE, 20_000_000n)
    expect(flow.state.get()).toMatchObject({
      view: "form",
      busy: false,
      failure: { code: "peerCash.payeeRejected" },
    })
    expect(await records()).toEqual([])
  })

  it("drops the cash-out when its withdrawal closes before it goes out", async () => {
    const { flow, records } = world()
    await flow.sell(SALE, 20_000_000n)
    await flow.abandon()
    expect(flow.state.get().view).toBe("form")
    expect(await records()).toEqual([])
  })

  it("opens on one cash-out's status when a withdrawal's detail names it", () => {
    const flow = openPeerCashFlow({
      cashOuts: createPeerCashOuts({
        db: openDatabase(memoryBackend(new Map())).scoped("t."),
        now: () => 1,
      }),
      keys: KEYS,
      peerCash: async () => ({} as unknown as PeerCash),
      hasCashOuts: true,
      open: 3,
    })
    expect(flow.state.get()).toMatchObject({ view: "status", index: 3 })
  })
})

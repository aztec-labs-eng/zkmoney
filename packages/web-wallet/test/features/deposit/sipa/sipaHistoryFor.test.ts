// @vitest-environment node
/** The pipeline's history scan of another account: it records deposits and claims or publishes nothing. */
import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

const h = vi.hoisted(() => ({
  scan: vi.fn(async () => ({ complete: true })),
  claim: vi.fn(async () => ({ complete: true })),
  republish: vi.fn(async () => true),
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  scanSipaDeposits: h.scan,
  claimSipaDeposits: h.claim,
}))
vi.mock("../../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 31337 }),
}))
vi.mock("../../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ portal: `0x${"0a".repeat(20)}`, l2Token: `0x${"0b".repeat(32)}` }),
  l1PublicClient: () => ({ client: true }),
}))
vi.mock("../../../../src/features/deposit/sipaRail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/features/deposit/sipaRail")>()),
  pinnedToken: async () => ({ address: `0x${"0c".repeat(20)}`, symbol: "DAI", decimals: 18 }),
  railRows: async () => [],
}))

const {
  createCatchUp,
  createMilestones,
  createSipaDeposits,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
} = await import("@obsidion/front-core")
const { createFundingStamps } = await import("../../../../src/features/deposit/fundDeposit")
const { sipaPipeline } = await import("../../../../src/features/deposit/sipaTasks")

const PREVIOUS = AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)

const KEYS = { nullifierHidingKey: 1n, stealthKey: { publicKey: "pk" }, recoveryAccount: "0xr" }

function pipeline(keys = fixed("keys", KEYS as never)) {
  const db = openDatabase(memoryBackend())
  const store = createSipaDeposits({ db, account: true })
  const catchUp = createCatchUp()
  return sipaPipeline({
    store,
    db,
    wallet: fixed("wallet", { networkId: "0xnet", node: {} } as never),
    keys,
    discovery: fixed("discovery", {} as never),
    deployments: fixed("deployments", { at: 0, deployments: [] }),
    account: fixed("account", {} as never),
    token: fixed("token", {} as never),
    milestones: createMilestones({ catchUp }),
    visible: memoryStore(true).readonly,
    catchUp,
    custody: memoryStore<string | null>(null).readonly,
    stamps: createFundingStamps(store),
    refreshBalance: async () => {},
    republish: h.republish,
  })
}

describe("sipaPipeline.historyFor", () => {
  it("records the deposits, settles the claimed ones, and claims or republishes none", async () => {
    expect(await pipeline().historyFor(PREVIOUS)).toEqual({ completed: true })

    expect(h.scan).toHaveBeenCalledTimes(1)
    const deps = (h.scan.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(deps).toMatchObject({ discover: true, recipient: PREVIOUS })
    expect(deps.onSweptAddressFunded).toBeUndefined()
    expect(deps.onSweepOverdue).toBeUndefined()
    expect(h.claim).toHaveBeenCalledTimes(1)
    const settle = (h.claim.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(settle).toMatchObject({ recipient: PREVIOUS })
    expect(settle.tokenServiceFor).toBeUndefined()
    expect(h.republish).not.toHaveBeenCalled()
  })

  it("answers incomplete when a pass fell short, and before the session's keys are ready", async () => {
    h.scan.mockResolvedValueOnce({ complete: false })
    expect(await pipeline().historyFor(PREVIOUS)).toEqual({ completed: false })
    h.claim.mockResolvedValueOnce({ complete: false })
    expect(await pipeline().historyFor(PREVIOUS)).toEqual({ completed: false })

    const locked = { ...fixed("keys", KEYS), get: () => ({ status: "pending" }) }
    expect(await pipeline(locked as never).historyFor(PREVIOUS)).toEqual({ completed: false })
  })
})

/** The pool task, once boot let it run, refills on a hand-out's wake rather than its cadence. */
import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createSipaDeposits,
  encodeRecord,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type SipaDeposit,
} from "@obsidion/front-core"
import {
  createSipaAddresses,
  sipaPoolDeployment,
} from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { defaultConfig } from "../../../support/page"
import { answered } from "../../../support/query"
import { oneRowTableRead, POOL_TOKEN } from "../../../support/sipaPoolTable"

const ACCOUNT = `0x${"a1".repeat(32)}`
const POOLED = "0x00000000000000000000000000000000000000c1"
const TUPLE = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
} as OxideEnvTuple

let stop: (() => void) | undefined
afterEach(() => stop?.())

/** A page whose pool holds one landed address whose broadcast routes `tokens`. */
async function pool(tokens: Address[] | undefined) {
  const pooled: SipaDeposit = {
    sipaAddress: POOLED,
    recipientL2Address: ACCOUNT,
    messageSecret: "0x1",
    recipientHash: "0x2",
    recoveryAddress: "",
    l1ChainId: 31337,
    networkId: "0xnet",
    amountAtomic: "0",
    tokenSymbol: "DAI",
    phase: "broadcast",
    startTime: 1,
    slot: {
      day: Math.floor(Date.now() / 86_400_000),
      nonce: 1,
      deployment: sipaPoolDeployment(TUPLE),
    },
    broadcast: {
      kind: "pool",
      source: { type: "slot" },
      state: "landed",
      createdAt: 1,
      failures: 0,
      ...(tokens ? { tokens } : {}),
    },
  }
  const backend = memoryBackend()
  // Saved by this version: no migration runs over it.
  await backend.apply([
    [`acct/sipaDeposits/${POOLED}`, encodeRecord(pooled)],
    ["acct/meta/sipaDeposits", "3"],
  ])
  const db = openDatabase(backend)
  const store = createSipaDeposits({ db, account: true, now: () => Date.now() })
  // The fill's first L2 read: it shows the refill started, and holds it there.
  const getBlock = vi.fn(() => new Promise<never>(() => {}))
  const addresses = createSipaAddresses({
    page: {
      config: defaultConfig,
      chain: { oxideTuple: answered(TUPLE), sipaDeploymentTable: oneRowTableRead(TUPLE) },
      now: () => Date.now(),
    } as never,
    store,
    wallet: fixed("wallet", { node: { getBlock }, networkId: "0xnet" } as never),
    keys: fixed("keys", { recipient: { toString: () => ACCOUNT } } as never),
    discovery: () => fixed("discovery", {} as never),
    deployments: () => ({ read: async () => [] } as never),
    identity: memoryStore({
      value: { handle: "alice", address: ACCOUNT, claimedAt: 1 },
      loaded: true,
      failed: false,
    }).readonly,
    railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
    wakeBroadcasts: () => {},
    wake: (task) => runtime.wake(task),
  })
  const runtime = startRuntime([addresses.pool], {
    db,
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  stop = () => runtime.stop()
  return { addresses, runtime, getBlock }
}

describe("sipaPool", () => {
  it("refills as soon as a hand-out takes the pooled address, not on its next tick", async () => {
    const { addresses, runtime, getBlock } = await pool([POOL_TOKEN])
    // Boot's run finds the pool full and fills nothing.
    await runtime.wake(addresses.pool)
    expect(getBlock).not.toHaveBeenCalled()

    const handed = await addresses.readyAddress(14 * 86_400_000)

    expect(handed?.address.toLowerCase()).toBe(POOLED)
    await vi.waitFor(() => expect(getBlock).toHaveBeenCalledOnce(), { timeout: 1_000 })
  })

  it.each<[string, Address[] | undefined]>([
    ["no stored routes", undefined],
    ["routes from before the table gained a token", [`0x${"e2".repeat(20)}` as Address]],
  ])("neither hands out nor counts a landed address with %s", async (_name, tokens) => {
    const { addresses, runtime, getBlock } = await pool(tokens)

    // Boot's run finds the pool empty and starts a fill, which the fake holds.
    void runtime.wake(addresses.pool)

    await vi.waitFor(() => expect(getBlock).toHaveBeenCalledOnce(), { timeout: 1_000 })
    expect(await addresses.readyAddress(14 * 86_400_000)).toBeNull()
  })
})

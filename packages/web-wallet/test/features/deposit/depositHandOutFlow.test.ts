// @vitest-environment node
/**
 * The deposit screen's hand-out over a fake address source that derives on an answer the case
 * holds. Its abort runs against the real source too.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createSipaDeposits,
  fixed,
  memoryBackend,
  openDatabase,
  service,
  type SipaKeys,
} from "@obsidion/front-core"
import type { Address } from "viem"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported } from "../../support/errors"
import { openDepositHandOutFlow } from "@obsidion/wallet-features/flows/deposit/depositHandOutFlow"
import {
  createSipaAddresses,
  type SipaAddresses,
} from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { defaultConfig, testPlatform } from "../../support/page"
import { answered } from "../../support/query"
import type { DepositAddress } from "@obsidion/wallet-features/sipa/depositTarget"

const ACCOUNT = `0x${"a1".repeat(32)}`
const ADDRESS = "0x00000000000000000000000000000000000000c1" as Address
const TUPLE = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
} as OxideEnvTuple

type Source = Pick<SipaAddresses, "depositAddress">

/** Derivations the case answers in order. */
function fakeSource() {
  const pending: { resolve(a: DepositAddress): void; reject(e: unknown): void }[] = []
  const source: Source = {
    async depositAddress(_tag, opts) {
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject })
        opts?.signal?.addEventListener("abort", () => reject(new WalletError("aborted")))
      })
    },
  }
  return { source, pending }
}

let modals: ErrorModalPayload[] = []
let unsubscribe = () => {}
beforeAll(() => {
  unsubscribe = onReported((p) => modals.push(p))
  return () => unsubscribe()
})
afterEach(() => {
  modals = []
})

function open(source: Source, platform = testPlatform()) {
  const flow = openDepositHandOutFlow(
    () => ({ handle: "alice", account: ACCOUNT, addresses: source }),
    platform,
  )
  const screen = new AbortController()
  flow.start(screen.signal)
  return { flow, screen }
}

describe("depositHandOutFlow", () => {
  it("derives one address however many callers ask, a StrictMode replay among them", async () => {
    const { source, pending } = fakeSource()
    const { flow, screen } = open(source)
    // StrictMode ends the first start and starts again.
    screen.abort()
    flow.start(new AbortController().signal)
    const asks = [flow.handOut(), flow.handOut()]
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]!.resolve({ address: ADDRESS, name: "alice" })

    expect(await Promise.all(asks)).toEqual([true, true])
    // Asked after the address is held, before any view re-renders.
    expect(await flow.handOut()).toBe(true)
    expect(pending).toHaveLength(1)
    expect(flow.state.get()).toMatchObject({ address: { address: ADDRESS }, running: undefined })
  })

  it("reports a failed derivation once, and derives again on the next ask", async () => {
    const { source, pending } = fakeSource()
    const { flow } = open(source)
    const first = flow.handOut()
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]!.reject(new WalletError("unknown"))
    expect(await first).toBe(false)
    expect(flow.state.get().failed).toBe(true)
    expect(modals).toHaveLength(1)

    const second = flow.handOut()
    expect(flow.state.get().failed).toBe(false)
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[1]!.resolve({ address: ADDRESS, name: "alice" })
    expect(await second).toBe(true)
  })

  it("reports a derivation a closed session aborted, and counts no failed resolve", async () => {
    const platform = testPlatform()
    const event = vi.spyOn(platform.telemetry, "event")
    const { source, pending } = fakeSource()
    const { flow } = open(source, platform)
    const ask = flow.handOut()
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]!.reject(new WalletError("aborted", "keys closed"))
    expect(await ask).toBe(false)
    expect(flow.state.get().failed).toBe(true)
    expect(modals).toHaveLength(1)
    expect(event.mock.calls.map(([name]) => name)).not.toContain("address_resolve_failed")
  })

  it("starts no derivation once the screen has gone", async () => {
    const { source, pending } = fakeSource()
    const { flow, screen } = open(source)
    screen.abort()
    expect(await flow.handOut()).toBe(false)
    expect(pending).toHaveLength(0)
  })

  it("ends a derivation waiting for the keys with the screen, and reports nothing", async () => {
    const { source } = fakeSource()
    const { flow, screen } = open(source)
    const ask = flow.handOut()
    screen.abort()
    expect(await ask).toBe(false)
    expect(flow.state.get()).toMatchObject({ failed: false, running: undefined })
    expect(modals).toEqual([])
  })
})

describe("the fake address source", () => {
  /** The real source, with the account's keys never ready. */
  async function realSource(): Promise<Source> {
    const keys = service<[], SipaKeys>(
      "sipaKeys",
      { from: [], retry: "manual" },
      () => new Promise<never>(() => {}),
    )
    return createSipaAddresses({
      page: {
        config: defaultConfig,
        chain: { oxideTuple: answered(TUPLE) },
        now: () => Date.now(),
      } as never,
      store: createSipaDeposits({
        db: openDatabase(memoryBackend()),
        account: true,
        now: () => Date.now(),
      }),
      wallet: fixed("wallet", {} as never),
      keys,
      discovery: () => fixed("discovery", {} as never),
      deployments: () => ({ read: async () => [] } as never),
      wakeBroadcasts: () => {},
    })
  }

  for (const [name, make] of [
    ["fake", async () => fakeSource().source],
    ["real", realSource],
  ] as const) {
    it(`${name}: a derivation waiting for the keys ends with its signal`, async () => {
      const source = await make()
      const screen = new AbortController()
      const derived = source.depositAddress("alice", { signal: screen.signal })
      screen.abort()
      await expect(derived).rejects.toThrow()
    })
  }
})

// The balance the app is shown: Main's stored read, complete once read after the deposits settled.
// And the holdings the page's chain lists, which take in the vaults the profile defines, and the
// MultiStepExecutor it reads for a burn.
import type { Features } from "@obsidion/config-client"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  memoryStore,
  queries,
  type BalanceEntry,
  type SipaDeposit,
  type Page,
  type TicketDeviceKeys,
} from "@obsidion/front-core/headless"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { describe, expect, it, vi } from "vitest"
import { depositsSettled, mobilePage, shownBalance } from "../src/app/session"

const DAI = { symbol: "DAI", decimals: 18 }
const NO_TICKETS = memoryStore<TicketDeviceKeys>({
  ticketSignups: new Map(),
  ticketSpent: null,
  loaded: true,
}).readonly
const read = (readAt?: number): BalanceEntry => ({ scope: "s", token: "t", atomic: 5n, readAt })

describe("shownBalance", () => {
  it("shows nothing before Main's first read", () => {
    expect(shownBalance(undefined, 10, DAI)).toBeUndefined()
  })

  it("is complete only for a read after the deposits settled", () => {
    expect(shownBalance(read(20), 10, DAI)).toEqual({ atomic: "5", ...DAI, complete: true })
    expect(shownBalance(read(10), 10, DAI)?.complete).toBe(false)
    expect(shownBalance(read(5), 10, DAI)?.complete).toBe(false)
    expect(shownBalance(read(), 10, DAI)?.complete).toBe(false)
  })

  it("is incomplete while a deposit pass fell short or a sweep settles", () => {
    expect(shownBalance(read(20), undefined, DAI)?.complete).toBe(false)
  })
})

describe("depositsSettled", () => {
  const ME = "0xMe"
  const none = { records: [] }
  const at = (phase: SipaDeposit["phase"], recipientL2Address = "0xme") => ({
    phase,
    recipientL2Address,
  })
  const waiting = { records: [at("claimed"), at("pendingClaim")] }

  it("holds nothing until the claim replayed every deposit", () => {
    expect(depositsSettled(false, none, undefined, ME)).toBeUndefined()
    expect(depositsSettled(true, none, undefined, ME)).toBe(0)
  })

  it("holds nothing while a swept deposit waits on L2", () => {
    expect(depositsSettled(true, waiting, 30, ME)).toBeUndefined()
  })

  it("dates from the claim's last balance read", () => {
    expect(depositsSettled(true, { records: [at("claimed")] }, 30, ME)).toBe(30)
  })

  it("waits on no deposit to another account, such as a rotated wallet's previous one", () => {
    expect(depositsSettled(true, { records: [at("pendingClaim", "0xprevious")] }, 30, ME)).toBe(30)
  })
})

describe("mobilePage", () => {
  const address = (byte: string) => `0x${byte.repeat(20)}`
  const MAIN = address("a1")
  const VAULT = address("bd")
  const bridge = (key: string, portal: string, byte: string) => ({
    key,
    bridgeId: `brg-${key}-sandbox`,
    token: address(byte),
    portal,
    l2Token: `0x${byte.repeat(32)}`,
    plainWithdrawalExecutor: address(byte),
  })
  // A deployment with no feature for the vault: only the profile's Savings portals define it.
  const manifest = {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-10-20T00:00:00.000Z",
        updatedAt: "2026-10-20T00:00:00.000Z",
        chainId: "31337",
        rollupVersion: "1",
        enclaveUrl: "http://localhost:5071/rpc",
        features: {
          "fea-multistep-sandbox": {
            project: "multistep",
            bridges: {},
            contracts: {
              multiStepExecutor: address("e0"),
              portalDepositAdapter: address("e1"),
              erc4626Adapter: address("e2"),
            },
          },
        },
        bridges: [bridge("dai", MAIN, "d1"), bridge("steakusdc", VAULT, "d4")],
      },
    ],
  }

  // The page's chain over the deployment above, pinned at Main.
  const pinnedChain = () => {
    const pinned = pinnedOxideDeployment(manifest, { portal: MAIN })
    const visible = memoryStore(true).readonly
    const page = {
      query: queries({ pace: createPace(), visible, now: Date.now }),
      now: Date.now,
      visible,
      wallet: memoryStore({ status: "pending" }).readonly,
      config: { network: Network.SANDBOX },
      platform: { provers: { goldenTicket: {} } },
      chain: { l1Client: () => ({}), oxideDeployment: { read: async () => pinned } },
    } as unknown as Page
    const profile = {
      assets: [],
      portals: {
        main: [MAIN],
        savings: [{ id: "steakusdc", portal: VAULT, base: MAIN, conversion: "None" }],
      },
      holdings: ["steakusdc"],
      holdingCopy: {},
      invest: undefined,
      investCopy: {},
      features: {},
      featuresUnread: false,
    }
    return mobilePage(page, profile, "1", {} as never, {} as never, NO_TICKETS).chain
  }

  it("lists a vault the profile's Savings portals define among the chain's holdings", async () => {
    const { holdings } = await pinnedChain().holdings.read()
    expect(holdings.map(({ id }) => id)).toEqual(["steakusdc"])
  })

  it("reads the deployment's MultiStepExecutor only for a portal the deployment lists", async () => {
    const chain = pinnedChain()
    const tuple = (portal: string) => ({ portal } as OxideEnvTuple)
    expect((await chain.multiStepExecutor(tuple(MAIN)))?.address).toBe(address("e0"))
    expect(await chain.multiStepExecutor(tuple(address("ff")))).toBeUndefined()
  })

  it("fails a price its source never answers, rather than leave it loading", async () => {
    const visible = memoryStore(true).readonly
    const page = {
      query: queries({ pace: createPace(), visible, now: Date.now }),
      now: Date.now,
      visible,
      wallet: memoryStore({ status: "pending" }).readonly,
      config: { network: Network.SANDBOX },
      platform: { provers: { goldenTicket: {} } },
      chain: { l1Client: () => ({}) },
    } as unknown as Page
    const profile = {
      assets: [],
      portals: { main: [MAIN], savings: [] },
      holdings: [],
      holdingCopy: {},
      invest: undefined,
      investCopy: {},
      features: {},
      featuresUnread: false,
      pricesUrl: "https://prices.test",
    }
    // A source that ends only with its request, whose time is up at once.
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new Error("late")))
    vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) =>
      signal?.aborted ? Promise.reject(signal.reason) : new Promise(() => {}),
    )
    try {
      const { assetPrices } = mobilePage(page, profile, "1", {} as never, {} as never, NO_TICKETS)
      await expect(assetPrices.price("ethereum:0x1").read()).rejects.toMatchObject({
        code: "price.unavailable",
      })
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it("reads bridge fills only where the features document names a spoke pool", () => {
    const visible = memoryStore(true).readonly
    const page = {
      query: queries({ pace: createPace(), visible, now: Date.now }),
      now: Date.now,
      visible,
      wallet: memoryStore({ status: "pending" }).readonly,
      config: { network: Network.SANDBOX },
      platform: { provers: { goldenTicket: {} } },
      chain: { l1Client: () => ({}) },
    } as unknown as Page
    const profile = {
      assets: [],
      portals: { main: [MAIN], savings: [] },
      holdings: [],
      holdingCopy: {},
      invest: undefined,
      investCopy: {},
    }
    const configOf = (features: Features) =>
      mobilePage(
        page,
        { ...profile, features, featuresUnread: false },
        "1",
        {} as never,
        {} as never,
        NO_TICKETS,
      ).config
    expect(
      readsBridgeFills(
        configOf({
          across: {
            spokePool: address("5c"),
            apiUrl: "https://across.test",
            chains: [],
            oxide: {},
          },
        }),
      ),
    ).toBe(true)
    expect(readsBridgeFills(configOf({}))).toBe(false)
  })
})

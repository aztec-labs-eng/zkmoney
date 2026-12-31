// A withdrawal to another network, from the chains the page lists to the burn it signs: what Across
// publishes about it never names the account.
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import {
  createOperations,
  createProver,
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  passThroughScreener,
  queries,
  type Page,
  type TicketDeviceKeys,
} from "@obsidion/front-core/headless"
import { bridgeRefundEscrowAddress } from "@obsidion/sdk"
import { getAddress } from "viem"
import { describe, expect, it } from "vitest"
import { bridgedSession } from "../src/app/bridged"
import { mobilePage } from "../src/app/session"
import { withdrawNetworks } from "../src/app/withdraw"
import { feeCap } from "./support/feeCap"

const address = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
/** An address as a payload's bytes hold it. */
const hex = (at: string) => at.slice(2).toLowerCase()
const BASE = 8453
const PORTAL = address("a1")
const FEE_JAR = address("6a")
const FACTORY = address("ef")
const EXECUTOR = address("e0")
const RECIPIENT = address("dd")
/** The user's own L1 account, which owns their tag. */
const ACCOUNT = address("ac")

/** The page over a deployment whose multi-step feature lists `contracts` beside its executor. */
function pageOver(contracts: Record<string, string>) {
  const manifest = {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-12-30T00:00:00.000Z",
        updatedAt: "2026-12-30T00:00:00.000Z",
        chainId: "1",
        rollupVersion: "1",
        enclaveUrl: "http://localhost:5071/rpc",
        accountFactory: address("af"),
        fees: { jar: FEE_JAR },
        features: {
          "fea-multistep-sandbox": {
            project: "multistep",
            bridges: {},
            contracts: {
              multiStepExecutor: EXECUTOR,
              makerPsmAdapter: address("e1"),
              curveAdapter: address("e2"),
              acrossAdapter: address("e3"),
              ...contracts,
            },
          },
        },
        bridges: [
          {
            key: "dai",
            bridgeId: "brg-dai-sandbox",
            token: address("d1"),
            portal: PORTAL,
            l2Token: `0x${"1a".repeat(32)}`,
            plainWithdrawalExecutor: address("d2"),
          },
        ],
      },
    ],
  }
  const pinned = pinnedOxideDeployment(manifest, { portal: PORTAL })
  const visible = memoryStore(true).readonly
  const page = {
    query: queries({ pace: createPace(), visible, now: Date.now }),
    now: Date.now,
    visible,
    wallet: memoryStore({ status: "pending" }).readonly,
    config: { network: Network.SANDBOX, l1ChainId: 1 },
    prover: createProver({ now: Date.now }),
    platform: {
      telemetry: { event: () => {} },
      passkey: { isCancelled: () => false },
    },
    sponsors: { context: async () => ({}) },
    chain: {
      // The account factory answers the user's account.
      l1Client: () => ({ readContract: async () => ACCOUNT }),
      oxideDeployment: { read: async () => pinned },
      oxideTuple: { read: async () => pinned.pinned.tuple },
      currentTxAmountCap: { read: async () => 10n ** 24n },
      tokenMetadata: () => ({ read: async () => ({ symbol: "DAI", decimals: 18 }) }),
    },
  } as unknown as Page
  const profile = {
    assets: [],
    portals: { main: [PORTAL], savings: [] },
    holdings: [],
    holdingCopy: {},
    invest: undefined,
    investCopy: {},
    features: {
      across: {
        spokePool: address("5c"),
        apiUrl: "https://across.test",
        chains: [
          {
            chainId: BASE,
            name: "Base",
            etaMinutes: 1,
            out: [{ symbol: "USDC", address: address("c0") }],
          },
        ],
        oxide: {},
      },
    } as never,
    featuresUnread: false,
  }
  const tickets = memoryStore<TicketDeviceKeys>({
    ticketSignups: new Map(),
    ticketSpent: null,
    loaded: true,
  }).readonly
  return mobilePage(page, profile, "1", {} as never, {} as never, tickets)
}

/** Sends 100 DAI to Base as the app's payment does: the payload its release publishes, and its record. */
async function sentToBase(page: ReturnType<typeof pageOver>) {
  const db = openDatabase(memoryBackend())
  const now = Date.now
  const burns: Buffer[] = []
  const ready = (value: unknown) => ({ ready: async () => value })
  const session = {
    db,
    operations: createOperations({ db, now }),
    withdrawals: createWithdrawals({ db, now }),
    withdrawalTracker: {},
    wake: async () => {},
    oweFpcRefuel: () => {},
    burnDurations: { add: async () => {} },
    auth: { getSecretKey: async () => ({ toString: () => `0x${"11".repeat(32)}` }) },
    wallet: ready({ networkId: "0xnet", node: {} }),
    contractService: ready({}),
    account: ready({ getAddress: () => ({ toString: () => `0x${"2a".repeat(32)}` }) }),
    token: ready({
      fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
      exitToL1PrivateSponsored: async (
        _to: unknown,
        amount: string,
        _sponsor: unknown,
        opts: { withdrawal: { multiStep: { operation: { userPayload: Buffer } } } },
      ) => {
        burns.push(opts.withdrawal.multiStep.operation.userPayload)
        return { txHash: `0x${"0a".repeat(32)}`, blockNumber: 1, amount: BigInt(amount) }
      },
    }),
    page: {
      ...page,
      // The routes are the page's own; only the price needs an L1 and Across.
      bridge: {
        ...page.bridge,
        bridgeOutQuote: () => ({
          refresh: () => {},
          read: async () => ({
            quote: {
              acrossFee: 500_000n,
              minReceived: 97_000_000n,
              minDeposit: 0n,
              tip: { relayerTip: 10n ** 18n },
              withdrawalFee: 10n ** 17n,
              withdrawalRelayerTip: 0n,
              proverTip: 0n,
            },
          }),
        }),
      },
    },
  }
  const { payments } = bridgedSession(session as never, {
    prepare: async () => {},
    feesTooHigh: feeCap(false),
    tag: "ada",
    networkId: "1",
    screener: passThroughScreener,
    decimals: 18,
    book: { upsertL1WalletContact: async () => ({} as never) },
    madeLink: () => undefined,
    payout: {
      arrival: async () => undefined,
      coins: async () => ["DAI"],
      etherfi: async () => false,
    },
    investLine: () => undefined,
  })
  await payments.withdraw.run(
    { amount: "100", address: RECIPIENT, chainId: BASE, lands: "97000000" },
    () => {},
  )
  const [record] = await session.withdrawals.all()
  return { published: burns[0]!.toString("hex"), refund: record!.bridgeOut!.refundEscrow! }
}

describe("a withdrawal to another network", () => {
  it("refunds a single-use escrow, and names the account nowhere in what the release publishes", async () => {
    const page = pageOver({ recoveryEscrowFactory: FACTORY })
    const sent = [await sentToBase(page), await sentToBase(page)]
    for (const { published, refund } of sent) {
      expect(refund.factory).toBe(FACTORY)
      expect(published).toContain(hex(bridgeRefundEscrowAddress(refund)))
      expect(published).toContain(hex(RECIPIENT))
      expect(published).not.toContain(hex(ACCOUNT))
    }
    expect(new Set(sent.map(({ refund }) => bridgeRefundEscrowAddress(refund))).size).toBe(2)
  })

  it("lists no network until the deployment has the escrows' factory", async () => {
    const listed = async (contracts: Record<string, string>) =>
      (await withdrawNetworks(pageOver(contracts))).map(({ name }) => name)
    expect(await listed({ recoveryEscrowFactory: FACTORY })).toEqual(["Base"])
    expect(await listed({})).toEqual([])
  })
})

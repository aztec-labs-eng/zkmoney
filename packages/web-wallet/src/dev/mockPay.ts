/**
 * Dev `/dev/mock/pay/<name>[?tag=<payee>][&network=<slug|chainId>][&coin=<symbol>]`: the pay
 * page's flow, or its bridge screens, for a $25 request on fakes: the resolved address, a connected
 * wallet, the bridge quotes and the bridge's status.
 */
import { parseUnits, type Hex } from "viem"
import type { FoundPayDetails, FoundSplit, RequestInlinePacket, Split } from "@obsidion/front-core"
import type { WebWalletConfig } from "../config/env"
import { buildErc20TransferUri } from "@obsidion/wallet-features/eip681"
import type { AccountlessResolveResult } from "@obsidion/wallet-features/flows/requests/accountlessRequest"
import { holdPayment, paymentOf } from "@obsidion/wallet-features/flows/requests/unresolvedPayment"
import { DEMO_HANDLE } from "./demoFixtures"
import { DEMO_L1_TOKEN } from "./fakeL1Rpc"
import { chainFor, type DemoMock } from "./demoMock"
import type { PayMockName } from "../app/devRoutes"
import {
  mockBridgeIn,
  mockBridgeRecord,
  originLoaders,
  SIPA,
  type BridgeStatus,
} from "./mockDeposit"

const REQUESTED = parseUnits("25", 18)
const FEE = parseUnits("1", 18)
/** The request's token: a bridge-in that pays it bridges the same token. */
const LANDING = { symbol: "DAI", decimals: 18 }
/** The request's $26 gross lands from about 26.03 on the origin chain at the fake bridge's 0.1%. */
const BRIDGED = { input: "26.03", output: "26", fee: "0.03" }
const PAYEE = "brave-otter-42"
const REQUEST_ID = `0x00${"5a".repeat(31)}` as Hex

interface MockDef {
  /**
   * A split's link in place of the request: its shares as the list shows them. The demo account
   * opens a split that names it as its payer, not as a visitor.
   */
  split?: "open" | "own" | "nameless" | "settled" | "mine" | "places"
  bridge?: { step: "amount" | "progress" | "status"; sending?: boolean; status?: BridgeStatus }
  /** A payment from this browser may still land. */
  unresolved?: boolean
  /** The request names the requester's ways to be paid outside zk.money. */
  ways?: boolean
}

export const PAY_MOCKS: Record<PayMockName, MockDef> = {
  "pay-sheet": {},
  "pay-ways": { ways: true },
  "pay-unresolved": {
    unresolved: true,
  },
  "pay-bridge-amount": {
    bridge: { step: "amount" },
  },
  "pay-bridge-review": {
    bridge: { step: "progress" },
  },
  "pay-bridge-approving": {
    bridge: { step: "progress", sending: true },
  },
  "pay-bridge-pending": {
    bridge: { step: "status", status: "pending" },
  },
  "pay-bridge-filled": {
    bridge: { step: "status", status: "filled" },
  },
  "pay-bridge-failed": {
    bridge: { step: "status", status: "failed" },
  },
  "pay-bridge-expired": {
    bridge: { step: "status", status: "expired" },
  },
  "pay-bridge-refunded": {
    bridge: { step: "status", status: "refunded" },
  },
  "split": { split: "open" },
  "split-own": { split: "own" },
  "split-nameless": { split: "nameless" },
  "split-settled": { split: "settled" },
  "split-mine": { split: "mine" },
  "split-places": { split: "places" },
}

const SPLIT_SEED = `0x${"5b".repeat(16)}` as Hex
const PAY_DETAILS_SEED = `0x${"5c".repeat(16)}` as Hex
const SHARE = parseUnits("31", 18)

/**
 * The split's shares: Ada and someone off the list have paid, Bo and Sam owe, one place is open.
 * The demo account's split names it in Sam's place. A nameless split's three places are all open,
 * and one is paid. A split of places names Bo, leaves two places open at different amounts and
 * has one more paid.
 */
function splitShares(kind: NonNullable<MockDef["split"]>): Split["shares"] {
  if (kind === "nameless")
    return [
      { payer: { open: true }, amountAtomic: SHARE, state: "paid" },
      { payer: { open: true }, amountAtomic: SHARE, state: "owed" },
      { payer: { open: true }, amountAtomic: SHARE, state: "owed" },
    ]
  if (kind === "places")
    return [
      { payer: { name: "Bo" }, amountAtomic: SHARE, state: "owed" },
      { payer: { open: true }, amountAtomic: parseUnits("24", 18), state: "owed" },
      { payer: { open: true }, amountAtomic: parseUnits("40", 18), state: "owed" },
      { payer: { open: true }, amountAtomic: parseUnits("24", 18), state: "paid" },
    ]
  if (kind === "own")
    return [
      { payer: { name: "Ada" }, amountAtomic: parseUnits("24", 18), state: "paid" },
      { payer: { name: "Kit" }, amountAtomic: SHARE, state: "paidOutside" },
      { payer: { name: "Bo" }, amountAtomic: SHARE, state: "owed" },
      { payer: { name: "Sam" }, amountAtomic: parseUnits("28.5", 18), state: "owed" },
    ]
  const state = kind === "settled" ? "paid" : "owed"
  return [
    { payer: { name: "Ada" }, amountAtomic: SHARE, state: "paid" },
    { payer: { name: "Bo" }, amountAtomic: SHARE, state },
    { payer: kind === "mine" ? { tag: DEMO_HANDLE } : { name: "Sam" }, amountAtomic: SHARE, state },
    { payer: { open: true }, amountAtomic: SHARE, state: "paidOutside" },
    { payer: { open: true }, amountAtomic: SHARE, state },
  ]
}

/** The requester's ways to be paid: a UK bank account and Revolut. */
const PAY_DETAILS: FoundPayDetails = {
  version: 1,
  lastId: 2,
  methods: [
    {
      id: 1,
      kind: "bank",
      country: "GB",
      name: "Joe Andrews",
      format: "gb",
      fields: { sortCode: "601613", account: "31926819" },
    },
    { id: 2, kind: "app", app: "revolut", handle: "@joeandrews" },
  ],
}

/** The mock named `name`; undefined for no such mock. */
export function payMock(
  name: string,
  query: URLSearchParams,
  config: WebWalletConfig,
  now: () => number,
): DemoMock | undefined {
  const def = PAY_MOCKS[name as PayMockName]
  if (!def) return undefined
  const tag = query.get("tag")?.toLowerCase() ?? PAYEE
  const request: RequestInlinePacket = {
    requestId: REQUEST_ID,
    requesterTag: tag,
    amountAtomic: REQUESTED,
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    networkId: "",
    ...(def.ways && {
      note: "Rent for March",
      payDetails: { seed: PAY_DETAILS_SEED, methods: [1, 2] },
    }),
  }
  const resolve = (amount: bigint): AccountlessResolveResult => ({
    sipaAddress: SIPA,
    token: DEMO_L1_TOKEN,
    decimals: 18,
    feeAtomic: FEE,
    grossAtomic: amount + FEE,
    paymentUri: buildErc20TransferUri({
      token: DEMO_L1_TOKEN,
      chainId: config.l1ChainId,
      to: SIPA,
      rawAmount: amount + FEE,
    }),
    deployment: "active",
  })
  if (def.split) {
    const split: FoundSplit = {
      version: 1,
      // The mock is built before its page, so the page's clock can't date it.
      createdAt: Date.UTC(2026, 7, 31, 20),
      note: "Dinner at Taberna",
      token: { address: `0x${"1b".repeat(32)}`, ...LANDING },
      requester: { tag },
      mineAtomic: SHARE,
      shares: splitShares(def.split),
      payDetails: { seed: PAY_DETAILS_SEED, methods: [1, 2] },
      cancelled: false,
    }
    return {
      connected: false,
      loaders: {
        ...originLoaders(config),
        accountlessRequest: async (packet) => resolve(packet.amountAtomic),
        split: async () => split,
        payDetails: async () => PAY_DETAILS,
      },
      seed: async () => ({
        split: {
          seed: SPLIT_SEED,
          ...(def.split === "mine" && { account: true }),
          reports: { depositAddress: async () => undefined, paidAnotherWay: async () => undefined },
          chainIdentity: {
            l1ChainId: config.l1ChainId,
            rollupVersion: "1",
            rollupAddress: `0x${"5d".repeat(20)}`,
            inboxAddress: `0x${"5e".repeat(20)}`,
          },
        },
      }),
    }
  }
  const chainId = chainFor(query.get("network"), true, config)
  const symbol = query.get("coin")?.toUpperCase() ?? LANDING.symbol
  return {
    connected: true,
    // Every status read finds the bridge still pending, so nothing reads an origin chain.
    bridgeInProvider: {
      ...mockBridgeIn(config, now),
      status: async () => ({ status: "pending" }),
    },
    loaders: {
      ...originLoaders(config),
      accountlessRequest: async () => resolve(REQUESTED),
      payDetails: async () => PAY_DETAILS,
    },
    async seed(session) {
      const { page } = session
      const payment = paymentOf(request, false)
      if (def.unresolved)
        await holdPayment(
          page.database,
          config.network,
          payment,
          { submission: "mock", sent: (REQUESTED + FEE).toString() },
          page.now(),
        )
      const status = def.bridge?.status
      const record =
        status &&
        (await session.bridgeIns.rebuild({
          ...mockBridgeRecord(chainId, symbol, LANDING, status, page.now(), BRIDGED),
          pays: { payee: tag, requestId: REQUEST_ID },
        }))
      return {
        ...(def.ways && { payReports: { paidAnotherWay: async () => undefined } }),
        pay: {
          request,
          bridge: def.bridge && {
            step: def.bridge.step,
            sending: def.bridge.sending,
            sent: record ? record.id : undefined,
          },
          origin: def.bridge && { chainId, symbol },
        },
      }
    },
  }
}

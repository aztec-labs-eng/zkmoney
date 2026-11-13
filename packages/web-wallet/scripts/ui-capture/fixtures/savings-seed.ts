import { encodeAbiParameters, toFunctionSelector, type Address, type Hex } from "viem"
import {
  deploymentOfTuples,
  SKY_PROJECT,
  SKY_ROLES,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import {
  balanceScope,
  WalletError,
  type BuiltMove,
  type MoveDirection,
  type MoveQuote,
} from "@obsidion/front-core"
import { DEMO_COMPLETE_ADDRESS, DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import {
  DEMO_WITHDRAWAL_FEE,
  DEMO_WITHDRAWAL_FEE_BENEFICIARY,
  installL1RpcStub,
  type RpcHandler,
} from "../../../src/dev/fakeL1Rpc"
import type { Session } from "../../../src/session/session"
import { fixtureState } from "./control"
import { field, TX_HASH } from "./data"

const UNIT = 10n ** 18n
const HOLDING = "fea-sky-capture"
const VAULT = "0x5a5d500000000000000000000000000000005a5d"
const ASSET = "0x05d5000000000000000000000000000000005d50"
const ASSET_SYMBOL = "USDS"
const SHARES_TOKEN = `0x${"5d".repeat(32)}`
const FACTORY = "0x5e5c000000000000000000000000000000000fac"
const BRIDGE = { main: "brg-dai-capture", savings: "brg-susds-capture" }

/** What a share redeems for now and a rate window ago: 3.8% a year. */
const SHARE_PRICE = (11n * UNIT) / 10n
const SHARE_PRICE_BEFORE = 1_099_211n * 10n ** 12n
/** Worth $550.00 at `SHARE_PRICE`. */
const SHARES = 500n * UNIT
/** What the shares cost: they have earned $10.00. */
const COST = 540n * UNIT

/** Both tips of a move, in DAI; a move in also pays the executor's fee. */
const TIPS = (56n * UNIT) / 100n

const FIXTURES = ["funded"] as const
type SavingsFixture = (typeof FIXTURES)[number]

/**
 * `?savingsFixture=funded`: one Sky holding with shares, a price, a settled move and one on its
 * way. It needs an active `flowFixture`, and each path a plan loads carries it.
 */
export function savingsFixture(): SavingsFixture | null {
  const name = new URLSearchParams(location.search).get("savingsFixture")
  if (name === null || !fixtureState()) return null
  if (!FIXTURES.includes(name as SavingsFixture))
    throw new WalletError("invariant", `unknown savings fixture ${name}`)
  return name as SavingsFixture
}

/** The demo's bridge and a Sky savings bridge, bound by one Sky feature. */
export function savingsDeployment(): PinnedOxideDeployment {
  const sky = {
    id: HOLDING,
    project: SKY_PROJECT,
    bridges: { [SKY_ROLES.base]: BRIDGE.main, [SKY_ROLES.held]: BRIDGE.savings },
    contracts: {
      skyEscrowFactory: FACTORY,
      skyWithdrawalExecutor: "0x5e5c000000000000000000000000000000000e8c",
    },
    variables: {},
  }
  const deployment = deploymentOfTuples([
    { ...DEMO_OXIDE_TUPLE, bridgeId: BRIDGE.main, features: [sky] },
    {
      ...DEMO_OXIDE_TUPLE,
      bridgeId: BRIDGE.savings,
      portal: "0xde1100000000000000000000000000000000da02",
      underlying: VAULT,
      l2Token: SHARES_TOKEN,
    },
  ])
  return { deployment, pinned: deployment.bridges[0]!, timestampMs: 0 }
}

const SELECTOR = {
  convertToAssets: toFunctionSelector("convertToAssets(uint256)"),
  asset: toFunctionSelector("asset()"),
  symbol: toFunctionSelector("symbol()"),
}
const word = (value: bigint): Hex => `0x${value.toString(16).padStart(64, "0")}`

/**
 * Answers the vault's reads, the share price by the block asked, and its asset's symbol; `base`
 * answers the rest.
 */
export function savingsRpc(base: RpcHandler): RpcHandler {
  return async (method, params = []) => {
    const [call, block] = params as [{ data?: Hex; to?: string } | undefined, unknown]
    const to = method === "eth_call" ? call?.to?.toLowerCase() : undefined
    const selector = call?.data?.slice(0, 10)
    if (to === ASSET && selector === SELECTOR.symbol)
      return encodeAbiParameters([{ type: "string" }], [ASSET_SYMBOL])
    if (to !== VAULT) return base(method, params)
    if (selector === SELECTOR.convertToAssets)
      return word(block === undefined || block === "latest" ? SHARE_PRICE : SHARE_PRICE_BEFORE)
    if (selector === SELECTOR.asset)
      return encodeAbiParameters([{ type: "address" }], [ASSET as Address])
    return base(method, params)
  }
}

/** A move's quote at the fixture's price and fees, without an L1 read. */
export function savingsQuote(direction: MoveDirection, amount: bigint): MoveQuote {
  const fee = direction === "in" ? DEMO_WITHDRAWAL_FEE : 0n
  const value = direction === "in" ? amount : (amount * SHARE_PRICE) / UNIT
  const conversionOut = value - fee - TIPS
  if (conversionOut <= 0n)
    throw new WalletError("move.tipsExceedAmount", "capture", {
      data: { tips: String(direction === "in" ? fee + TIPS : (TIPS * UNIT) / SHARE_PRICE) },
    })
  const expectedOut = direction === "in" ? (conversionOut * UNIT) / SHARE_PRICE : value
  return {
    routed: direction === "in" ? conversionOut : amount,
    relayerTip: TIPS / 2n,
    conversionOut,
    conversionMinOut: conversionOut,
    expectedOut,
    minOut: expectedOut,
    withdrawalFee: fee,
    ...(direction === "in" ? { feeBeneficiary: DEMO_WITHDRAWAL_FEE_BENEFICIARY } : {}),
  }
}

/** The shares under the demo account, the move that bought them, and a move in still on its way. */
export async function seedSavings(session: Session): Promise<void> {
  const { balanceStore, milestones, moves, page } = session
  if (!balanceStore)
    throw new WalletError("wallet.notReady", "the savings fixture seeds an account")
  installL1RpcStub(
    page.config.l1RpcUrl,
    savingsRpc((method, params) => window.ethereum!.request({ method, params })),
  )
  const now = Date.now()
  await balanceStore.write(
    balanceScope(page.config.network, DEMO_COMPLETE_ADDRESS),
    SHARES_TOKEN,
    SHARES,
  )
  // No sync runs here, so the seeded balances are the first: Savings shows after it.
  milestones.mark("firstBalance")
  const move = (id: string, amount: bigint, startTime: number): BuiltMove => ({
    id,
    holdingId: HOLDING,
    direction: "in",
    amount,
    nonce: field("5e") as Hex,
    recipientCommitment: field("5f") as Hex,
    scanFrom: 0n,
    startTime,
    quote: savingsQuote("in", amount),
    withdrawalLocalId: `capture-burn-${id}`,
    rail: "skyEscrow",
    escrow: {
      factory: FACTORY,
      address: "0x5e5c00000000000000000000000000000000e5c0",
      tip: TIPS / 2n,
    },
  })
  const DAY = 86_400_000
  const bought = move("capture-move-settled", COST + DEMO_WITHDRAWAL_FEE + TIPS, now - 30 * DAY)
  await moves.apply(bought.id, { type: "built", record: bought })
  await moves.apply(bought.id, { type: "burnMined" })
  await moves.apply(bought.id, { type: "released", txHash: TX_HASH as Hex, assets: COST })
  await moves.apply(bought.id, {
    type: "depositSeen",
    txHash: TX_HASH as Hex,
    deposit: { inboxIndex: 1n, amount: SHARES, at: bought.startTime + 3_600_000 },
  })
  await moves.apply(bought.id, { type: "claimed", at: bought.startTime + 3_660_000 })
  const arriving = move("capture-move-arriving", UNIT + DEMO_WITHDRAWAL_FEE + TIPS, now - 540_000)
  await moves.apply(arriving.id, { type: "built", record: arriving })
  await moves.apply(arriving.id, { type: "burnMined" })
}

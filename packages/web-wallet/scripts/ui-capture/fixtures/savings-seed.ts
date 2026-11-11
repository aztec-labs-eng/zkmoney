import { encodeAbiParameters, formatUnits, toFunctionSelector, type Address, type Hex } from "viem"
import {
  deploymentOfTuples,
  EXECUTOR_PROJECT,
  SKY_PROJECT,
  SKY_ROLES,
  VAULT_PROJECT,
  VAULT_ROLES,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import {
  balanceScope,
  RELAYER_MAX_PENDING_AGE_MS,
  WalletError,
  type BuiltMove,
  type MoveDirection,
  type MoveLimits,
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
import { field, ROLLUP, TX_HASH } from "./data"

const UNIT = 10n ** 18n
const MAIN_BRIDGE = "brg-dai-capture"
const FACTORY = "0x5e5c000000000000000000000000000000000fac"

/** A vault the fixture holds shares of: its bridge, its price now and a rate window ago. */
interface FixtureLine {
  holding: string
  bridgeId: string
  portal: Address
  vault: Address
  sharesToken: Hex
  shareSymbol: string
  asset: Address
  assetSymbol: string
  /** Answered for the asset where the demo's 18 is wrong. */
  assetDecimals?: number
  sharePrice: bigint
  sharePriceBefore: bigint
  shares: bigint
  /** What the shares cost, in the asset. */
  cost: bigint
}

/** Sky: 500 shares at 1.10, worth $550.00 at 3.8% a year; they cost $540.00. */
const SKY: FixtureLine = {
  holding: "fea-sky-capture",
  bridgeId: "brg-susds-capture",
  portal: "0xde1100000000000000000000000000000000da02",
  vault: "0x5a5d500000000000000000000000000000005a5d",
  sharesToken: `0x${"5d".repeat(32)}`,
  shareSymbol: "sUSDS",
  asset: "0x05d5000000000000000000000000000000005d50",
  assetSymbol: "USDS",
  sharePrice: (11n * UNIT) / 10n,
  sharePriceBefore: 1_099_211n * 10n ** 12n,
  shares: 500n * UNIT,
  cost: 540n * UNIT,
}

/** A USDC vault: 300 shares at 1.05, worth $315.00 at 6.5% a year; they cost $300.00. */
const USDC_VAULT: FixtureLine = {
  holding: "fea-vault-capture",
  bridgeId: "brg-vault-capture",
  portal: "0xde1100000000000000000000000000000000da03",
  vault: "0x7a01700000000000000000000000000000007a01",
  sharesToken: `0x${"7a".repeat(32)}`,
  shareSymbol: "vUSDC",
  asset: "0x05dc000000000000000000000000000000005dc0",
  assetSymbol: "USDC",
  assetDecimals: 6,
  sharePrice: 1_050_000n,
  sharePriceBefore: 1_048_733n,
  shares: 300n * UNIT,
  cost: 300n * 10n ** 6n,
}

/** Both tips of a move, in DAI; a move in also pays the executor's fee. */
const TIPS = (56n * UNIT) / 100n

/** A fixture: the lines it holds shares of, in deployment order, and what its profile lists. */
interface FixtureSpec {
  held: readonly FixtureLine[]
  /** Undefined: the profile names none, so the deployment's default lists. */
  listed?: readonly FixtureLine[]
  /** The balance store has not read the shares yet. */
  unread?: true
  /** How the USDC vault's price reads go: no rate a window ago, or no price at all. */
  vault?: "unrated" | "unpriced"
}

const BOTH = { held: [SKY, USDC_VAULT], listed: [SKY, USDC_VAULT] } as const

const FIXTURES = {
  funded: { held: [SKY] },
  vaults: BOTH,
  delayed: BOTH,
  capped: { held: [USDC_VAULT, SKY], listed: [USDC_VAULT, SKY] },
  fresh: { held: [SKY], listed: [SKY, USDC_VAULT] },
  exit: { held: [SKY, USDC_VAULT], listed: [SKY] },
  delisted: { held: [SKY], listed: [] },
  loading: { ...BOTH, unread: true },
  unrated: { ...BOTH, vault: "unrated" },
  unpriced: { ...BOTH, vault: "unpriced" },
} as const satisfies Record<string, FixtureSpec>
type SavingsFixture = keyof typeof FIXTURES
const spec = (fixture: SavingsFixture): FixtureSpec => FIXTURES[fixture]
/** The lines the deployment binds: those held, then those listed but not held. */
const deployed = ({ held, listed = [] }: FixtureSpec) => [
  ...held,
  ...listed.filter((line) => !held.includes(line)),
]

/** What the fixtures' profile calls each line; the vault is new. */
const WORDS = {
  [SKY.holding]: {
    rateName: "Sky Savings Rate",
    yieldFrom: "Sky Savings Rate, set by Sky governance",
    moveBack: "Any time",
    risk: "Low · backed 1:1 by dollar assets",
    provider: "Sky",
    terms: [
      {
        label: "Terms of Use",
        url: "https://docs.sky.money/legal/skybase-international/terms-of-use",
      },
      { label: "User Risks", url: "https://docs.sky.money/legal/skybase-international/user-risks" },
    ],
  },
  [USDC_VAULT.holding]: {
    rateName: "Steakhouse Prime on Morpho",
    new: true,
    yieldFrom: "Interest from USDC loans on Morpho",
    moveBack: "When the vault has funds free",
    risk: "Medium · lent to borrowers, curated by Steakhouse",
    provider: "Morpho",
    terms: [{ label: "Terms of Use", url: "https://morpho.org/terms-of-use" }],
  },
}

/**
 * `?savingsFixture=<name>`: `funded` is one Sky holding with shares, a price, a settled move and
 * one on its way; `vaults` adds a listed USDC vault the account also holds; `delayed` holds both
 * with a move delayed by each cause in place of the one on its way; `capped` lists the vault first,
 * with room for $50.00 and $105.00 free to pay out. `fresh` lists the vault without holding it.
 * `exit` lists Sky alone while the vault's shares stay held; `delisted` lists none while Sky's do.
 * `loading` holds both with their shares unread; `unrated` reads no rate for the vault, and
 * `unpriced` no price. It needs an active `flowFixture`, and each path a plan loads carries it.
 */
export function savingsFixture(): SavingsFixture | null {
  const name = new URLSearchParams(location.search).get("savingsFixture")
  if (name === null || !fixtureState()) return null
  if (!Object.hasOwn(FIXTURES, name))
    throw new WalletError("invariant", `unknown savings fixture ${name}`)
  return name as SavingsFixture
}

/** The holdings `fixture`'s profile lists; undefined where the deployment's default stands. */
export const savingsListed = (fixture: SavingsFixture): readonly string[] | undefined =>
  spec(fixture).listed?.map((line) => line.holding)

/** The fixtures' profile's words for each line. */
export const savingsWords = () => WORDS

/**
 * The demo's bridge and each of `fixture`'s vault bridges: Sky's bound by a Sky feature, any other
 * by a vault feature on the deployment's executor.
 */
export function savingsDeployment(fixture: SavingsFixture = "funded"): PinnedOxideDeployment {
  const lines = deployed(spec(fixture))
  const sky = {
    id: SKY.holding,
    project: SKY_PROJECT,
    bridges: { [SKY_ROLES.base]: MAIN_BRIDGE, [SKY_ROLES.held]: SKY.bridgeId },
    contracts: {
      skyEscrowFactory: FACTORY,
      skyWithdrawalExecutor: "0x5e5c000000000000000000000000000000000e8c",
    },
    variables: {},
  }
  const executor = {
    id: "fea-multistep-capture",
    project: EXECUTOR_PROJECT,
    bridges: {},
    contracts: {
      multiStepExecutor: "0xe8ec000000000000000000000000000000000e8e",
      portalDepositAdapter: "0xe8ec0000000000000000000000000000000000da",
      erc4626Adapter: "0xe8ec000000000000000000000000000000004626",
    },
    variables: {},
  }
  const vaults = lines
    .filter((line) => line !== SKY)
    .map((line) => ({
      id: line.holding,
      project: VAULT_PROJECT,
      bridges: { [VAULT_ROLES.base]: MAIN_BRIDGE, [VAULT_ROLES.held]: line.bridgeId },
      contracts: {},
      variables: { conversion: "None" },
    }))
  const features = [sky, ...(vaults.length > 0 ? [executor, ...vaults] : [])]
  const deployment = deploymentOfTuples([
    { ...DEMO_OXIDE_TUPLE, bridgeId: MAIN_BRIDGE, features },
    ...lines.map((line) => ({
      ...DEMO_OXIDE_TUPLE,
      bridgeId: line.bridgeId,
      portal: line.portal,
      underlying: line.vault,
      l2Token: line.sharesToken,
    })),
  ])
  return { deployment, pinned: deployment.bridges[0]!, timestampMs: 0 }
}

const SELECTOR = {
  convertToAssets: toFunctionSelector("convertToAssets(uint256)"),
  asset: toFunctionSelector("asset()"),
  symbol: toFunctionSelector("symbol()"),
  decimals: toFunctionSelector("decimals()"),
}
const word = (value: bigint): Hex => `0x${value.toString(16).padStart(64, "0")}`
const LINES = [SKY, USDC_VAULT]

/**
 * Answers each vault's reads, its symbol and the share price by the block asked, and its asset's
 * symbol and decimals; `vault` takes the USDC vault's price or rate away. `base` answers the rest.
 */
export function savingsRpc(base: RpcHandler, vault?: FixtureSpec["vault"]): RpcHandler {
  return async (method, params = []) => {
    const [call, block] = params as [{ data?: Hex; to?: string } | undefined, unknown]
    const to = method === "eth_call" ? call?.to?.toLowerCase() : undefined
    const selector = call?.data?.slice(0, 10)
    const asset = LINES.find((line) => line.asset === to)
    if (asset && selector === SELECTOR.symbol)
      return encodeAbiParameters([{ type: "string" }], [asset.assetSymbol])
    if (asset?.assetDecimals !== undefined && selector === SELECTOR.decimals)
      return word(BigInt(asset.assetDecimals))
    const line = LINES.find((held) => held.vault === to)
    if (line && selector === SELECTOR.convertToAssets) {
      const latest = block === undefined || block === "latest"
      // No data: a vault with no code at the block read, so no price or no rate.
      const reads = line === USDC_VAULT ? vault : undefined
      if (reads === "unpriced" || (reads === "unrated" && !latest)) return "0x"
      return word(latest ? line.sharePrice : line.sharePriceBefore)
    }
    if (line && selector === SELECTOR.symbol)
      return encodeAbiParameters([{ type: "string" }], [line.shareSymbol])
    if (line && selector === SELECTOR.asset)
      return encodeAbiParameters([{ type: "address" }], [line.asset])
    return base(method, params)
  }
}

/** A move's quote at its line's price and the fixture's fees, whatever its vault takes. */
function lineQuote(line: FixtureLine, direction: MoveDirection, amount: bigint): MoveQuote {
  const asset = 10n ** BigInt(line.assetDecimals ?? 18)
  const assets = (dai: bigint) => (dai * asset) / UNIT
  const fee = direction === "in" ? DEMO_WITHDRAWAL_FEE : 0n
  // In DAI: what the burn is worth, and what the fees leave of it.
  const value = direction === "in" ? amount : (((amount * line.sharePrice) / UNIT) * UNIT) / asset
  const net = value - fee - TIPS
  if (net <= 0n)
    throw new WalletError("move.tipsExceedAmount", "capture", {
      data: {
        tips: String(direction === "in" ? fee + TIPS : (assets(TIPS) * UNIT) / line.sharePrice),
      },
    })
  const conversionOut = direction === "in" ? assets(net) : net
  const expectedOut = direction === "in" ? (conversionOut * UNIT) / line.sharePrice : assets(value)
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

/**
 * A move's quote without an L1 read; Sky's line where `holdingId` names none. Past its line's
 * limits it throws `move.routeUnread`, as a route the vault reverts does.
 */
export function savingsQuote(
  direction: MoveDirection,
  amount: bigint,
  holdingId?: string,
): MoveQuote {
  const quote = lineQuote(
    LINES.find((held) => held.holding === holdingId) ?? SKY,
    direction,
    amount,
  )
  const limits = holdingId === undefined ? NO_LIMIT : savingsLimits(holdingId)
  if (direction === "in" ? quote.conversionOut > limits.maxDeposit : amount > limits.maxRedeem)
    throw new WalletError("move.routeUnread", "capture")
  return quote
}

const NO_LIMIT: MoveLimits = { maxDeposit: 2n ** 255n, maxRedeem: 2n ** 255n }

/** What a holding's vault takes now: under `capped` the USDC vault has little room and little free. */
export const savingsLimits = (holdingId: string): MoveLimits =>
  savingsFixture() === "capped" && holdingId === USDC_VAULT.holding
    ? { maxDeposit: 50n * 10n ** 6n, maxRedeem: 100n * UNIT }
    : NO_LIMIT

const DAY = 86_400_000

/**
 * The `delayed` fixture's moves, each past its burn with the release still out: a move in to a
 * vault at its cap, a move out of a vault with nothing free, and a move in to Sky the relayer
 * dropped after its max pending age.
 */
const DELAYED: readonly {
  id: string
  line: FixtureLine
  direction: MoveDirection
  amount: bigint
  age: number
  limits?: MoveLimits
}[] = [
  {
    id: "capture-move-vault-full",
    line: USDC_VAULT,
    direction: "in",
    amount: 120n * UNIT,
    age: 2 * 3_600_000,
    limits: { ...NO_LIMIT, maxDeposit: 0n },
  },
  {
    id: "capture-move-illiquid",
    line: USDC_VAULT,
    direction: "out",
    amount: 40n * UNIT,
    age: 5 * 3_600_000,
    limits: { ...NO_LIMIT, maxRedeem: 0n },
  },
  {
    id: "capture-move-dropped",
    line: SKY,
    direction: "in",
    amount: 75n * UNIT,
    age: RELAYER_MAX_PENDING_AGE_MS + DAY,
  },
]

/**
 * Each line's shares under the demo account, the move that bought them, and a move in to Sky still
 * on its way, or under `delayed` the delayed moves.
 */
export async function seedSavings(session: Session, fixture: SavingsFixture): Promise<void> {
  const { balanceStore, milestones, moves, page, withdrawals } = session
  if (!balanceStore)
    throw new WalletError("wallet.notReady", "the savings fixture seeds an account")
  installL1RpcStub(
    page.config.l1RpcUrl,
    savingsRpc(
      (method, params) => window.ethereum!.request({ method, params }),
      spec(fixture).vault,
    ),
  )
  const now = Date.now()
  const scope = balanceScope(page.config.network, DEMO_COMPLETE_ADDRESS)
  const { held, unread } = spec(fixture)
  if (!unread)
    for (const line of deployed(spec(fixture)))
      await balanceStore.write(scope, line.sharesToken, held.includes(line) ? line.shares : 0n)
  // No sync runs here, so the seeded balances are the first: Savings shows after it.
  milestones.mark("firstBalance")
  const move = (
    line: FixtureLine,
    id: string,
    amount: bigint,
    startTime: number,
    direction: MoveDirection = "in",
  ): BuiltMove => ({
    id,
    holdingId: line.holding,
    direction,
    amount,
    nonce: field("5e") as Hex,
    recipientCommitment: field("5f") as Hex,
    scanFrom: 0n,
    startTime,
    quote: lineQuote(line, direction, amount),
    withdrawalLocalId: `capture-burn-${id}`,
    ...(line === SKY
      ? {
          rail: "skyEscrow",
          escrow: {
            factory: FACTORY,
            address: "0x5e5c00000000000000000000000000000000e5c0",
            tip: TIPS / 2n,
          },
        }
      : { rail: "executor", destination: line.portal }),
  })
  const fees = DEMO_WITHDRAWAL_FEE + TIPS
  for (const [index, line] of held.entries()) {
    const cost = (line.cost * UNIT) / 10n ** BigInt(line.assetDecimals ?? 18)
    const id = line === SKY ? "capture-move-settled" : `capture-move-${line.holding}`
    const bought = move(line, id, cost + fees, now - (30 - index) * DAY)
    await moves.apply(bought.id, { type: "built", record: bought })
    await moves.apply(bought.id, { type: "burnMined" })
    await moves.apply(bought.id, { type: "released", txHash: TX_HASH as Hex, assets: line.cost })
    await moves.apply(bought.id, {
      type: "depositSeen",
      txHash: TX_HASH as Hex,
      deposit: {
        inboxIndex: BigInt(index + 1),
        amount: line.shares,
        at: bought.startTime + 3_600_000,
      },
    })
    await moves.apply(bought.id, { type: "claimed", at: bought.startTime + 3_660_000 })
  }
  if (fixture !== "delayed") {
    const arriving = move(SKY, "capture-move-arriving", UNIT + fees, now - 540_000)
    await moves.apply(arriving.id, { type: "built", record: arriving })
    await moves.apply(arriving.id, { type: "burnMined" })
    return
  }
  for (const delayed of DELAYED) {
    const startTime = now - delayed.age
    const built = move(delayed.line, delayed.id, delayed.amount, startTime, delayed.direction)
    await moves.apply(built.id, { type: "built", record: built })
    await moves.apply(built.id, { type: "burnMined" })
    // The burn, mined and waiting on its release: what the move's wait counts from.
    await withdrawals.create({
      localId: built.withdrawalLocalId,
      networkId: ROLLUP,
      recipient: delayed.line === SKY ? FACTORY : delayed.line.portal,
      amount: formatUnits(delayed.amount, 18),
      rawAmount: delayed.amount.toString(),
      tokenSymbol: delayed.direction === "in" ? "DAI" : delayed.line.shareSymbol,
      tokenDecimals: 18,
      recipientProvenance: "saved-recipient",
      phase: "finalizing_l1",
      startTime,
      minedAt: startTime,
      l2TxHash: TX_HASH as Hex,
      blockNumber: 4212,
    })
    if (delayed.limits)
      await moves.apply(built.id, { type: "observed", limits: delayed.limits, at: now })
  }
}

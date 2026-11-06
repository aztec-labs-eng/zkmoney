// A sandbox-shaped deployment with one yield holding, and in-memory fakes of the moves' ports.
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { MoveRail, OxideBridge } from "@obsidion/core/oxide"
import type {
  ConversionAdapter,
  HoldingAdapters,
  TermsAdapter,
  TermsLimits,
  MoveBurn,
  MoveDeposit,
  MoveQuote,
} from "@obsidion/sdk"
import { maxUint256 } from "viem"
import type { Address, Hash, Hex } from "viem"
import { openDatabase } from "../../../src/engine/database"
import type { Database } from "../../../src/engine/database"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import type { MemoryBackend } from "../../../src/engine/memoryBackend"
import { createMoveStore } from "../../../src/engine/moves"
import { holdingCatalog } from "../../../src/engine/holdings"
import type { HoldingKind } from "@obsidion/core/oxide"
import type { HoldingListing } from "../../../src/engine/holdings"
import { createWithdrawals } from "../../../src/engine/withdrawals"
import { listHoldings } from "../../../src/core/services/holdings/listHoldings"
import type { MovesDeps } from "../../../src/core/services/moves/moveFlows"
import type { MoveDirection } from "../../../src/engine/moveTransition"
import { WalletError } from "../../../src/engine/errors"
import type { L1Call, MovesAccount, MoveRoutes } from "../../../src/core/services/moves/types"

export const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
export const VAULT = "0x00000000000000000000000000000000000000b1" as Address
export const EXECUTOR = "0x00000000000000000000000000000000000000e1" as Address
export const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
export const VAULT_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
export const PSM_VAULT = "0x00000000000000000000000000000000000000b2" as Address
export const PSM_PORTAL = "0x4E6142c98D83c8D14b09668d90583E940A646458"
export const WETH = "0x00000000000000000000000000000000000000f1" as Address
export const WETH_PORTAL = "0x5E6142c98D83c8D14b09668d90583E940A646458"
export const ETH_VAULT = "0x00000000000000000000000000000000000000b3" as Address
export const ETH_VAULT_PORTAL = "0x6E6142c98D83c8D14b09668d90583E940A646458"
export const RELEASE_TX = `0x${"de".repeat(32)}` as Hash
export const RECOVERY_TX = `0x${"ce".repeat(32)}` as Hash
export const BURN_TX = `0x${"bb".repeat(32)}`
export const SUSDS = "0x00000000000000000000000000000000000000d2" as Address
export const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
export const SKY_FACTORY = "0x00000000000000000000000000000000000000fa" as Address
export const SKY_EXECUTOR = "0x00000000000000000000000000000000000000e5" as Address
export const ESCROW = "0x00000000000000000000000000000000000000ec" as Address

const bridge = (id: string, underlying: string, portal: string, byte: string) => ({
  bridgeId: id,
  token: DAI,
  underlying,
  portal,
  l2Token: `0x${byte.repeat(32)}`,
  plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
  l2Broadcaster: `0x${"b0".repeat(32)}`,
  operationExecutor: `0x${"0e".repeat(20)}`,
})

const manifest = (bridges: object[] = [], features: object = {}) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: "dep-sandbox",
      deployedAt: "2026-10-13T20:24:20.754Z",
      updatedAt: "2026-10-14T20:24:20.754Z",
      chainId: "31337",
      rollupVersion: "1",
      enclaveUrl: "https://enclave.example/rpc",
      feeToken: DAI,
      bridges: [
        bridge("brg-dai", DAI, DAI_PORTAL, "a1"),
        bridge("brg-vault", VAULT, VAULT_PORTAL, "c3"),
        bridge("brg-psm", PSM_VAULT, PSM_PORTAL, "d4"),
        ...bridges,
      ],
      features: {
        ...features,
        "fea-vault-mock": {
          project: "position",
          bridges: { main: "brg-dai", position: "brg-vault" },
          contracts: {},
          variables: { conversion: "None" },
        },
        "fea-vault-psm": {
          project: "position",
          bridges: { main: "brg-dai", position: "brg-psm" },
          contracts: {},
          variables: { conversion: "Psm" },
        },
        "fea-multistep-sandbox": {
          project: "multi_step",
          bridges: {},
          contracts: {
            multiStepExecutor: EXECUTOR,
            erc4626Adapter: "0x00000000000000000000000000000000000000e2",
            portalDepositAdapter: "0x00000000000000000000000000000000000000e3",
            skyConverterAdapter: "0x00000000000000000000000000000000000000e4",
          },
        },
      },
    },
  ],
})

export const DEPLOYMENT = pinnedOxideDeployment(manifest(), { portal: DAI_PORTAL }).deployment

const WETH_HOLDING = {
  "fea-token-weth": {
    project: "position",
    bridges: { main: "brg-dai", position: "brg-weth" },
    contracts: {},
    variables: { conversion: "None" },
  },
}

/** {@link DEPLOYMENT} with a wrapped native token holding, which the profile lists as WETH_LISTING. */
export const WETH_DEPLOYMENT = pinnedOxideDeployment(
  manifest([bridge("brg-weth", WETH, WETH_PORTAL, "e5")], WETH_HOLDING),
  { portal: DAI_PORTAL },
).deployment

/** {@link WETH_DEPLOYMENT} with a yield holding whose base is the WETH spot holding. */
export const ETH_YIELD_DEPLOYMENT = pinnedOxideDeployment(
  manifest(
    [
      bridge("brg-weth", WETH, WETH_PORTAL, "e5"),
      bridge("brg-ethv", ETH_VAULT, ETH_VAULT_PORTAL, "f6"),
    ],
    {
      ...WETH_HOLDING,
      "fea-vault-eth": {
        project: "position",
        bridges: { main: "brg-weth", position: "brg-ethv" },
        contracts: {},
        variables: { conversion: "None" },
      },
    },
  ),
  { portal: DAI_PORTAL },
).deployment

export const listing = (
  featureId: string,
  kind: HoldingKind,
  held: string,
  portal: string,
): HoldingListing => ({ featureId, kind, held, portal, name: featureId, riskText: "test" })

/** The retired escrow beside the sUSDS bridge, and the engine's holding on the same shares. */
const SKY_FEATURES = {
  "fea-sky-sandbox": {
    project: "sky",
    bridges: { sUsds: "brg-susds", dai: "brg-dai" },
    contracts: { skyEscrowFactory: SKY_FACTORY, skyWithdrawalExecutor: SKY_EXECUTOR },
  },
  "fea-vault-sky": {
    project: "position",
    bridges: { main: "brg-dai", position: "brg-susds" },
    contracts: {},
    variables: { conversion: "None" },
  },
}

/** {@link DEPLOYMENT} with the sUSDS bridge: the escrow's holding, and the engine's on the same token. */
export const SKY_DEPLOYMENT = pinnedOxideDeployment(
  manifest([bridge("brg-susds", SUSDS, SUSDS_PORTAL, "b2")], SKY_FEATURES),
  { portal: DAI_PORTAL },
).deployment

export const WETH_LISTING = listing("fea-token-weth", "spot", WETH, WETH_PORTAL)
export const SKY_LISTING = listing("fea-vault-sky", "yield", SUSDS, SUSDS_PORTAL)
export const SKY_ESCROW_LISTING = listing("fea-sky-sandbox", "yield", SUSDS, SUSDS_PORTAL)
export const ETH_YIELD_LISTING = listing("fea-vault-eth", "yield", ETH_VAULT, ETH_VAULT_PORTAL)

/** The profile's holdings: one ready, one with no route, one the manifest lacks, one wrong. */
export const LISTINGS: HoldingListing[] = [
  listing("fea-vault-mock", "yield", VAULT, VAULT_PORTAL),
  listing("fea-vault-psm", "yield", PSM_VAULT, PSM_PORTAL),
  listing("fea-vault-absent", "yield", VAULT, VAULT_PORTAL),
  listing("fea-vault-mock", "yield", PSM_VAULT, VAULT_PORTAL),
]

const unbound: ConversionAdapter = {
  kind: "None",
  bind: () => Promise.reject(new Error("the fake routes bind no conversion")),
}
const unboundTerms: TermsAdapter = {
  kind: "erc4626",
  bind: () => Promise.reject(new Error("the fake routes bind no terms")),
}
export const ADAPTERS: HoldingAdapters = {
  conversions: { None: unbound },
  terms: { erc4626: unboundTerms },
}

export const QUOTE = {
  direction: "in",
  amount: 100n,
  routed: 98n,
  minOut: 95n,
  expectedOut: 98n,
  conversionOut: 98n,
  conversionMinOut: 98n,
  relayerTip: 2n,
  proverTip: 0n,
} as unknown as MoveQuote

export const UNBOUNDED: TermsLimits = { maxDeposit: maxUint256, maxRedeem: maxUint256 }

/** The L1 a fake route reads: the vault's limits, and the deposit once a release made it. */
export function fakeL1() {
  return {
    limits: UNBOUNDED,
    deposit: undefined as MoveDeposit | undefined,
    /** A deposit per direction, in place of `deposit`. */
    deposits: {} as Partial<Record<MoveDirection, MoveDeposit>>,
    head: 7n,
    /** Whether the relayer released every burn's withdrawal; none until a test says so. */
    released: false,
    /** Whether every escrow has run; none until a test says so. */
    escrowRan: false,
    /** Every escrow's recovery, once a test says one went back out. */
    escrowRecovered: undefined as { txHash: Hash; to: Address; at: number } | undefined,
    /** Each block range the escrow fake was asked an outcome over. */
    outcomeRanges: [] as { from: bigint; to: bigint }[],
    /** Each recovery call the escrow fake built: the move, where to, and the signer. */
    recoveries: [] as { id: string; to: Address; account: Address }[],
  }
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** What every fake port reads the same way. */
function fakeReads(l1: ReturnType<typeof fakeL1>) {
  return {
    findDeposit: async (
      _route: unknown,
      args: { direction: MoveDirection; fromBlock: bigint; toBlock?: bigint },
    ) => {
      const deposit = l1.deposits[args.direction] ?? l1.deposit
      if (!deposit || deposit.blockNumber < args.fromBlock) return undefined
      if (args.toBlock !== undefined && deposit.blockNumber > args.toBlock) return undefined
      return deposit
    },
    released: async () => l1.released,
    limits: async () => l1.limits,
    usdPerAsset: async () => 10n ** 18n,
    assetsOf: async (_route: unknown, shares: bigint) => shares * 2n,
    token: async () => ({ symbol: "DAI", decimals: 18 }),
    commitment: async () => `0x${"0c".repeat(32)}` as Hex,
    head: async () => l1.head,
    blockAt: async (timeMs: number) => {
      const block = BigInt(Math.floor(timeMs / 1000))
      return block < l1.head ? block : l1.head
    },
  } satisfies Partial<MoveRoutes>
}

/** The executor rail's fake. */
export function fakeRoutes(l1: ReturnType<typeof fakeL1>): MoveRoutes {
  const built = (amount: bigint, calls: { target: Address; call: string }[]) => ({
    target: EXECUTOR,
    executor: EXECUTOR,
    calls,
    payloadBytes: 3,
    withdrawal: { multiStep: { operation: { amount } } as never },
  })
  return {
    ...fakeReads(l1),
    read: async ({ base, held }) =>
      ({
        deployment: {
          executor: EXECUTOR,
          held: { portal: held.portal, token: held.underlying, asset: DAI },
          base: { portal: base.portal, token: base.underlying },
        },
      } as never),
    quote: async (_route, direction, amount) => ({
      ...QUOTE,
      direction,
      amount,
      routed: amount - QUOTE.relayerTip,
    }),
    build: (_route, args) =>
      built(args.amount, [
        { target: EXECUTOR, call: "erc4626Deposit" },
        { target: EXECUTOR, call: "portalDeposit" },
      ]),
    wrapsNative: async () => false,
    quoteSend: async (_route, _holding, _send, amount) => ({
      relayerTip: QUOTE.relayerTip,
      routed: amount - QUOTE.relayerTip,
      out: amount - QUOTE.relayerTip,
      minOut: 0n,
    }),
    buildSend: (_route, _send, _quote, args) =>
      built(args.amount, [{ target: EXECUTOR, call: "unwrapWeth" }]),
    outcome: async () => ({ kind: "ran" as const }),
    owns: (_route, burn) => !burn.escrow && sameAddress(burn.executor, EXECUTOR),
  }
}

const noRoute = (what: string) => new WalletError("holding.noRoute", `the escrow ${what}`)

/** The escrow rail's fake: moves out only, into one escrow, which `l1.escrowRan` runs. */
export function fakeEscrowRoutes(l1: ReturnType<typeof fakeL1>): MoveRoutes {
  return {
    ...fakeReads(l1),
    read: async ({ base, held }) =>
      ({
        deployment: {
          held: { portal: held.portal, token: held.underlying, asset: DAI },
          base: { portal: base.portal, token: base.underlying },
        },
        factory: SKY_FACTORY,
      } as never),
    quote: async (_route, direction, amount) => {
      if (direction !== "out") throw new WalletError("holding.exitOnly", "the escrow")
      return {
        ...QUOTE,
        direction,
        amount,
        routed: amount - QUOTE.relayerTip,
        escrowTips: { release: 1n, escrow: 1n },
      }
    },
    build: () => ({
      target: ESCROW,
      executor: SKY_EXECUTOR,
      calls: [{ target: SKY_FACTORY, call: "deployAndExecute" }],
      payloadBytes: 64,
      withdrawal: { escrow: { escrow: ESCROW } as never },
      escrow: { factory: SKY_FACTORY, address: ESCROW, tip: 1n },
    }),
    wrapsNative: async () => false,
    quoteSend: async () => {
      throw noRoute("sends nowhere")
    },
    buildSend: () => {
      throw noRoute("sends nowhere")
    },
    outcome: async (_route, move, range) => {
      l1.outcomeRanges.push(range)
      if (!move.escrow) return undefined
      if (l1.escrowRan) return { kind: "ran" }
      return l1.escrowRecovered && { kind: "recovered", ...l1.escrowRecovered }
    },
    owns: (_route, burn) => !!burn.escrow && sameAddress(burn.escrow.factory, SKY_FACTORY),
    recover: async (_route, move, keys, to) => {
      l1.recoveries.push({ id: move.id, to, account: keys.account })
      return { to: SKY_FACTORY, data: `0x${"ff".repeat(4)}` as Hex }
    },
  }
}

export const deposited = (amount = 98n): MoveDeposit => ({
  amount,
  inboxIndex: 3n,
  messageKey: `0x${"4d".repeat(32)}` as Hex,
  txHash: RELEASE_TX,
  blockNumber: 7n,
})

/** The salts each rail derives from a nonce: the executor's and the escrow's differ. */
export const SALTS: Record<MoveRail, { recipient: Fr; recovery: Fr }> = {
  executor: { recipient: new Fr(1n), recovery: new Fr(2n) },
  skyEscrow: { recipient: new Fr(3n), recovery: new Fr(4n) },
}

/** An account whose bridges hold balances and whose claims credit them. */
export function fakeAccount(): MovesAccount & {
  balances: Map<string, bigint>
  claimed: Set<bigint>
  sent: string[]
  /** Each burn's source portal, direction and target, in order. */
  burned: [string, string, string][]
  burnFails?: Error
  /** The executor burns each bridge's recovery events carry, by portal. */
  burns: Map<string, MoveBurn[]>
  /** The escrow burns, by portal. */
  escrowBurns: Map<string, MoveBurn[]>
  /** Each recovery call sent. */
  recovered: L1Call[]
} {
  const balances = new Map<string, bigint>([
    [DAI_PORTAL, 500n],
    [VAULT_PORTAL, 40n],
    [SUSDS_PORTAL, 30n],
  ])
  const claimed = new Set<bigint>()
  const account = {
    address: AztecAddress.ZERO,
    networkId: "sandbox",
    recoveryAccount: "0x00000000000000000000000000000000000000aa" as Address,
    balances,
    claimed,
    sent: [] as string[],
    burned: [] as [string, string, string][],
    burnFails: undefined as Error | undefined,
    burns: new Map<string, MoveBurn[]>(),
    escrowBurns: new Map<string, MoveBurn[]>(),
    recovered: [] as L1Call[],
    recovery: {
      sign: async (digest: Hex) => `0x${"5e".repeat(8)}${digest.slice(2)}` as Hex,
      send: async (call: L1Call) => {
        account.recovered.push(call)
        return RECOVERY_TX
      },
    },
    salts: (_nonce: Hex, rail: MoveRail) => SALTS[rail],
    balance: async (b: OxideBridge) => balances.get(b.portal) ?? 0n,
    async burn(burn: Parameters<MovesAccount["burn"]>[0], onTxHash: (h: string) => Promise<void>) {
      if (account.burnFails) throw account.burnFails
      await onTxHash(BURN_TX)
      account.sent.push(burn.operationId)
      account.burned.push([burn.source.portal, burn.direction, burn.target])
      balances.set(burn.source.portal, (balances.get(burn.source.portal) ?? 0n) - burn.amount)
      return { txHash: BURN_TX, blockNumber: 12 }
    },
    async claim(b: OxideBridge, deposit: { inboxIndex: bigint; amount: bigint }) {
      if (claimed.has(deposit.inboxIndex)) return
      claimed.add(deposit.inboxIndex)
      balances.set(b.portal, (balances.get(b.portal) ?? 0n) + deposit.amount)
    },
    moveBurns: async (b: OxideBridge, rail: MoveRail) =>
      (rail === "executor" ? account.burns : account.escrowBurns).get(b.portal) ?? [],
  }
  return account
}

export interface Harness {
  backend: MemoryBackend
  db: Database
  l1: ReturnType<typeof fakeL1>
  account: ReturnType<typeof fakeAccount>
  /** The executor rail's port. */
  routes: MoveRoutes
  /** The escrow rail's. */
  escrowRoutes: MoveRoutes
  deps: MovesDeps
}

/** The moves' deps over one database; `backend` reopens it. */
export function harness(
  backend: MemoryBackend = memoryBackend(),
  now = () => 1_000,
  catalog = holdingCatalog(DEPLOYMENT, { portal: DAI_PORTAL }, LISTINGS),
): Harness {
  const db = openDatabase(backend)
  const l1 = fakeL1()
  const account = fakeAccount()
  const routes = fakeRoutes(l1)
  const escrowRoutes = fakeEscrowRoutes(l1)
  let operations = 0
  const deps: MovesDeps = {
    listed: listHoldings(catalog, ADAPTERS),
    adapters: ADAPTERS,
    routesFor: (rail) => (rail === "executor" ? routes : escrowRoutes),
    account,
    db,
    moves: createMoveStore({ db, now }),
    withdrawals: createWithdrawals({ db }),
    node: { getTxReceipt: async () => ({ status: "success" } as never) },
    operationId: () => `op-${++operations}`,
    wake: () => {},
    now,
  }
  return { backend, db, l1, account, routes, escrowRoutes, deps }
}

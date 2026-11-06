// A sandbox-shaped deployment with one yield holding, and in-memory fakes of the moves' ports.
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideBridge } from "@obsidion/core/oxide"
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
import type { MovesAccount, MoveRoutes } from "../../../src/core/services/moves/types"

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
export const BURN_TX = `0x${"bb".repeat(32)}`

const bridge = (id: string, underlying: string, portal: string, byte: string) => ({
  bridgeId: id,
  token: DAI,
  underlying,
  portal,
  l2Token: `0x${byte.repeat(32)}`,
  plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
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

export const WETH_LISTING = listing("fea-token-weth", "spot", WETH, WETH_PORTAL)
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
  }
}

export function fakeRoutes(l1: ReturnType<typeof fakeL1>): MoveRoutes {
  return {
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
      ({
        operation: {
          executor: EthAddress.fromString(EXECUTOR),
          amount: args.amount,
          userPayload: Buffer.from([1, 2, 3]),
        },
        calls: [
          { target: EXECUTOR, call: "erc4626Deposit" },
          { target: EXECUTOR, call: "portalDeposit" },
        ],
      } as never),
    wrapsNative: async () => false,
    quoteSend: async (_route, _holding, _send, amount) => ({
      relayerTip: QUOTE.relayerTip,
      routed: amount - QUOTE.relayerTip,
      out: amount - QUOTE.relayerTip,
      minOut: 0n,
    }),
    buildSend: (_route, _send, _quote, args) =>
      ({
        operation: {
          executor: EthAddress.fromString(EXECUTOR),
          amount: args.amount,
          userPayload: Buffer.from([1, 2, 3]),
        },
        calls: [{ target: EXECUTOR, call: "unwrapWeth" }],
      } as never),
    findDeposit: async (_route, args) => {
      const deposit = l1.deposits[args.direction] ?? l1.deposit
      if (!deposit || deposit.blockNumber < args.fromBlock) return undefined
      if (args.toBlock !== undefined && deposit.blockNumber > args.toBlock) return undefined
      return deposit
    },
    released: async () => l1.released,
    limits: async () => l1.limits,
    usdPerAsset: async () => 10n ** 18n,
    assetsOf: async (_route, shares) => shares * 2n,
    token: async () => ({ symbol: "DAI", decimals: 18 }),
    commitment: async () => `0x${"0c".repeat(32)}` as Hex,
    head: async () => l1.head,
    blockAt: async (timeMs) => {
      const block = BigInt(Math.floor(timeMs / 1000))
      return block < l1.head ? block : l1.head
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

/** An account whose bridges hold balances and whose claims credit them. */
export function fakeAccount(): MovesAccount & {
  balances: Map<string, bigint>
  claimed: Set<bigint>
  sent: string[]
  /** Each burn's source portal and direction, in order. */
  burned: [string, string][]
  burnFails?: Error
  /** The burns each bridge's recovery events carry, by portal. */
  burns: Map<string, MoveBurn[]>
} {
  const balances = new Map<string, bigint>([
    [DAI_PORTAL, 500n],
    [VAULT_PORTAL, 40n],
  ])
  const claimed = new Set<bigint>()
  const account = {
    address: AztecAddress.ZERO,
    networkId: "sandbox",
    recoveryAccount: "0x00000000000000000000000000000000000000aa" as Address,
    balances,
    claimed,
    sent: [] as string[],
    burned: [] as [string, string][],
    burnFails: undefined as Error | undefined,
    burns: new Map<string, MoveBurn[]>(),
    salts: () => ({ recipient: new Fr(1n), recovery: new Fr(2n) }),
    balance: async (b: OxideBridge) => balances.get(b.portal) ?? 0n,
    async burn(burn: Parameters<MovesAccount["burn"]>[0], onTxHash: (h: string) => Promise<void>) {
      if (account.burnFails) throw account.burnFails
      await onTxHash(BURN_TX)
      account.sent.push(burn.operationId)
      account.burned.push([burn.source.portal, burn.direction])
      balances.set(burn.source.portal, (balances.get(burn.source.portal) ?? 0n) - burn.amount)
      return { txHash: BURN_TX, blockNumber: 12 }
    },
    async claim(b: OxideBridge, deposit: { inboxIndex: bigint; amount: bigint }) {
      if (claimed.has(deposit.inboxIndex)) return
      claimed.add(deposit.inboxIndex)
      balances.set(b.portal, (balances.get(b.portal) ?? 0n) + deposit.amount)
    },
    moveBurns: async (b: OxideBridge) => account.burns.get(b.portal) ?? [],
  }
  return account
}

export interface Harness {
  backend: MemoryBackend
  db: Database
  l1: ReturnType<typeof fakeL1>
  account: ReturnType<typeof fakeAccount>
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
  let operations = 0
  const deps: MovesDeps = {
    listed: listHoldings(catalog, ADAPTERS),
    adapters: ADAPTERS,
    routes,
    account,
    db,
    moves: createMoveStore({ db, now }),
    withdrawals: createWithdrawals({ db }),
    node: { getTxReceipt: async () => ({ status: "success" } as never) },
    operationId: () => `op-${++operations}`,
    wake: () => {},
    now,
  }
  return { backend, db, l1, account, deps }
}

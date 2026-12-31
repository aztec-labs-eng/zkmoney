// An in-memory account and L1 for the moves' ports. Addresses, commitments, hashes and ids are
// stubs, never derived.
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bridgeOfTuple, type Holding, type OxideBridge } from "@obsidion/core/oxide"
import { TxInFlightError } from "@obsidion/core/errors"
import { readVaultMove, type WithdrawArgs } from "@obsidion/sdk"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { multiStepRecoveryDigest } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeFunctionData, isAddressEqual, parseGwei, zeroAddress, zeroHash } from "viem"
import type { Address, Hash, Hex, PublicClient, StateOverride } from "viem"
import type { L1Log, MoveDeposit, MoveDirection } from "../../../src/engine/moves/moveTransition"
import type {
  BlockRange,
  FoundDeposit,
  L1Call,
  MoveBurn,
  MovesAccount,
  RecoveryKeys,
} from "../../../src/core/services/moves/types"
import type { L1Tx, MoveL1 } from "./moveRoutesContract"
import { WalletError } from "../../../src/engine/errors"
import type { Withdrawals } from "../../../src/engine/withdrawals/withdrawals"

export const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
export const SUSDS = "0x00000000000000000000000000000000000000d2" as Address
/** sUSDS's asset. */
const USDS = "0x00000000000000000000000000000000000000d3" as Address
export const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458" as Address
export const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458" as Address
export const FEED = "0x000000000000000000000000000000000000feed" as Address
const CHAIN_ID = 31337
export const RECOVERY_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
/** Who the front says takes a release's tip. */
export const TIP_RECIPIENT = "0x00000000000000000000000000000000000000fe" as Address
/** A vault of DAI, its share token, and the portal of its bridge. */
export const VAULT = "0x00000000000000000000000000000000000007a1" as Address
export const VAULT_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458" as Address
/** A second vault of DAI on the same executor, which a swap moves `VAULT`'s shares into. */
export const VAULT_B = "0x00000000000000000000000000000000000007a2" as Address
export const VAULT_B_PORTAL = "0x4e6142C98D83C8d14B09668D90583e940a646458" as Address
export const MULTI_STEP_EXECUTOR = "0x00000000000000000000000000000000000000e6" as Address
/** The executor's adapter over Sky's DAI–USDS converter. */
export const SKY_CONVERTER_ADAPTER = "0x0000000000000000000000000000000000000ad3" as Address
const WAD = 10n ** 18n
/** Each fake portal's underlying token, by lowercase address. */
const UNDERLYING = new Map<string, Address>([
  [DAI_PORTAL.toLowerCase(), DAI],
  [SUSDS_PORTAL.toLowerCase(), SUSDS],
  [VAULT_PORTAL.toLowerCase(), VAULT],
  [VAULT_B_PORTAL.toLowerCase(), VAULT_B],
])
const BLOCK_MS = 12_000

/** A stub of `bytes` bytes, distinct per `tag` and `n`. */
const stub = (tag: number, n: number, bytes: number): Hex =>
  `0x${tag.toString(16).padStart(2, "0")}${n.toString(16).padStart(bytes * 2 - 2, "0")}`

const bridge = (token: Address, portal: Address, l2Byte: string): OxideBridge =>
  bridgeOfTuple({
    version: "dep-sandbox",
    gitSha: "",
    timestamp: "2026-10-14T20:24:20.754Z",
    deployedAt: "2026-10-14T20:24:20.754Z",
    portal,
    token,
    l2Token: `0x${l2Byte.repeat(32)}`,
    enclaveUrl: "https://enclave.example/rpc",
    pcr0: "",
    rollupVersion: "1",
  })

/** A vault of DAI on the DAI bridge, moved to and from it through `MULTI_STEP_EXECUTOR`. */
export const VAULT_HOLDING: Holding = {
  id: "fea-vault-sandbox",
  kind: "yield",
  l2Token: `0x${"c3".repeat(32)}`,
  base: bridge(DAI, DAI_PORTAL, "a1"),
  held: bridge(VAULT, VAULT_PORTAL, "c3"),
  terms: "erc4626",
  conversion: "None",
  executor: {
    id: "fea-multistep-sandbox",
    address: MULTI_STEP_EXECUTOR,
    adapters: {
      erc4626: "0x0000000000000000000000000000000000000ad1",
      portalDeposit: "0x0000000000000000000000000000000000000ad2",
      skyConverter: SKY_CONVERTER_ADAPTER,
    },
  },
}

/** Sky savings on the sUSDS bridge, on `VAULT_HOLDING`'s base bridge and executor. */
export const SKY_HOLDING: Holding = {
  ...VAULT_HOLDING,
  id: "fea-sky-sandbox",
  l2Token: `0x${"b2".repeat(32)}`,
  held: bridge(SUSDS, SUSDS_PORTAL, "b2"),
  conversion: "DaiUsds",
}

/** `VAULT_B` on `VAULT_HOLDING`'s executor. */
export const VAULT_B_HOLDING: Holding = {
  ...VAULT_HOLDING,
  id: "fea-vault-b-sandbox",
  l2Token: `0x${"c4".repeat(32)}`,
  held: bridge(VAULT_B, VAULT_B_PORTAL, "c4"),
}

const signature = (digest: Hex): Hex =>
  `0x${"5e".repeat(65 - (digest.length - 2) / 2)}${digest.slice(2)}`

export const RECOVERY_KEYS: RecoveryKeys = {
  salt: new Fr(4n),
  account: RECOVERY_ACCOUNT,
  sign: async (digest) => signature(digest),
}

/** A portal deposit another account makes ahead of a call it submits. */
interface AheadDeposit {
  portal: Address
  recipientCommitment: Hex
  amount: bigint
}

/**
 * An L1 a test drives through `MoveL1`: blocks, portal deposits, spent withdrawals, and the
 * multi-step executor's runs and recoveries, plus the L2 node's index of tx effects. `client`
 * answers a port's reads of the same state, from contracts at the fixtures' addresses.
 */
export function fakeL1(start = { number: 7n, timeMs: 1_700_000_000_000 }) {
  const blocks = [start]
  let txs = 0
  const deposits: (FoundDeposit & {
    portal: Address
    recipientCommitment: Hex
    logIndex?: number
  })[] = []
  const vaultEvents: VaultEvent[] = []
  const transfers: TokenTransfer[] = []
  const commitments = new Map<string, Hex>()
  const commitmentKey = (secret: Fr, recipient: AztecAddress) =>
    `${secret.toString()}:${recipient.toString()}`
  const spent: (L1Log & { portal: Address; withdrawalId: Hex })[] = []
  const executorRecoveries: (ExecutorRecovery & L1Log)[] = []
  const escrowEvents: EscrowEvent[] = []
  const head = () => blocks[blocks.length - 1] ?? start
  /** A block mined, or one before the fake's first at the same pace. */
  const blockOf = (number: bigint) => {
    const found = blocks.find((b) => b.number === number)
    if (found) return found
    if (number > start.number) throw new Error(`the fake L1 has not mined block ${number}`)
    return { number, timeMs: start.timeMs - Number(start.number - number) * BLOCK_MS }
  }
  const mined = () => {
    const last = head()
    blocks.push({ number: last.number + 1n, timeMs: last.timeMs + BLOCK_MS })
    return { txHash: stub(0xee, ++txs, 32) as Hash, blockNumber: head().number }
  }
  const within = (block: bigint, range: BlockRange) => block >= range.from && block <= range.to
  /** A portal's deposit of `amount` to `recipientCommitment` in `tx`, at `logIndex` in it. */
  const logDeposit = (
    tx: L1Tx,
    portal: Address,
    recipientCommitment: Hex,
    amount: bigint,
    logIndex?: number,
  ) => {
    const deposit = {
      inboxIndex: BigInt(deposits.length),
      amount,
      messageKey: stub(0x4d, deposits.length, 32),
      at: head().timeMs,
    } satisfies MoveDeposit
    const logged = logIndex === undefined ? {} : { logIndex }
    deposits.push({ ...tx, deposit, portal, recipientCommitment, ...logged })
    return deposit
  }
  /**
   * A portal's release pays the multi-step executor `value` of the portal's token at `logIndex` in
   * `tx`, before it calls it. Returns the token.
   */
  const paysExecutor = (tx: L1Tx, portal: Address, logIndex: number, value = 0n) => {
    const token = UNDERLYING.get(portal.toLowerCase())
    if (!token) throw new Error(`the fake L1 has no portal ${portal}`)
    transfers.push({ ...tx, token, from: portal, to: MULTI_STEP_EXECUTOR, value, logIndex })
    return token
  }
  const spentOn = (portal: Address, withdrawalId: Hex) =>
    spent.some((s) => isAddressEqual(s.portal, portal) && s.withdrawalId === withdrawalId)
  /**
   * A portal release; it reverts once the withdrawal is spent. The portal logs it after the
   * executor ran, so the logs the executor made in its tx come first: `logIndex` is the release's.
   */
  const releaseTx = (portal: Address, withdrawalId: Hex, logIndex = 0) => {
    if (spentOn(portal, withdrawalId)) throw new Error("WithdrawalAlreadyClaimed")
    const tx = mined()
    spent.push({ ...tx, portal, withdrawalId, logIndex })
    return tx
  }
  /**
   * `MultiStepExecutor.recover`: it takes the recovery account's signature over its digest, before
   * the deadline, releases the withdrawal and pays all of it but the prover tip to the recipient.
   * `ahead`: another account submits it in a tx of its own that first deposits to a commitment.
   */
  function executorRecovery(call: L1Call, ahead?: AheadDeposit) {
    const { functionName, args } = decodeFunctionData({
      abi: MultiStepExecutorAbi,
      data: call.data,
    })
    if (functionName !== "recover") throw new Error(`the fake L1 does not run ${functionName}`)
    const [portal, release, , account, signed, recipient, deadline] = args
    const { withdrawalId, content } = release
    const digest = multiStepRecoveryDigest({
      executor: call.to,
      chainId: BigInt(CHAIN_ID),
      withdrawalId,
      recipient,
      deadline,
    })
    if (!isAddressEqual(account, RECOVERY_ACCOUNT)) throw new Error("not the recovery account")
    if (signed !== signature(digest)) throw new Error("the executor refuses the signature")
    if (deadline * 1000n < BigInt(head().timeMs)) throw new Error("the signature has expired")
    const lead = ahead ? 1 : 0
    const tx = releaseTx(portal, withdrawalId, lead + 2)
    if (ahead) logDeposit(tx, ahead.portal, ahead.recipientCommitment, ahead.amount, 0)
    const amount = content.amount - content.proverTip
    const token = paysExecutor(tx, portal, lead, amount)
    const payout = { token, from: MULTI_STEP_EXECUTOR, to: recipient, value: amount }
    transfers.push({ ...tx, ...payout, logIndex: lead + 1 })
    executorRecoveries.push({ ...tx, withdrawalId, recipient, amount, logIndex: lead + 3 })
    return tx
  }

  const l1 = {
    /** What `shares` of the held token redeem for. */
    price: { shares: WAD, assets: (WAD * 105n) / 100n },
    /** Gas a simulated executor route uses, its tx's intrinsic gas included. */
    routeGas: 400_000n,
    /** How many of the next portal deposit reads leave their logs out, as a lagging node can. */
    shortDepositReads: 0,
    /** How many of the next withdrawal reads answer unspent, as a lagging node can. */
    unspentReads: 0,
    tokens: new Map<string, { symbol: string; decimals: number }>([
      [DAI.toLowerCase(), { symbol: "DAI", decimals: 18 }],
      [SUSDS.toLowerCase(), { symbol: "sUSDS", decimals: 18 }],
      [USDS.toLowerCase(), { symbol: "USDS", decimals: 18 }],
      [VAULT.toLowerCase(), { symbol: "vDAI", decimals: 18 }],
      [VAULT_B.toLowerCase(), { symbol: "vDAI2", decimals: 18 }],
    ]),

    mine: async () => {
      mined()
      return head()
    },
    deposit: async (portal: Address, recipientCommitment: Hex, amount: bigint) => {
      const tx = mined()
      return { ...tx, deposit: logDeposit(tx, portal, recipientCommitment, amount) }
    },
    /** A reorg drops `txHash`: its logs are gone, and a withdrawal it released can be again. */
    reorg: (txHash: Hash) => {
      const logged: { txHash: Hash }[][] = [
        deposits,
        vaultEvents,
        transfers,
        spent,
        executorRecoveries,
      ]
      for (const logs of logged) {
        logs.splice(0, logs.length, ...logs.filter((log) => log.txHash !== txHash))
      }
    },
    release: async (portal: Address, withdrawalId: Hex) => releaseTx(portal, withdrawalId),
    /**
     * The executor runs a vault move's route in one tx: the release of `release`'s withdrawal when
     * given, the vault's events, each of `assets`, then the destination portal's deposit of
     * `deposited`, then the vault events `trailing` names; the release first pays the executor.
     * `ahead`: another account submits the release in a tx of its own, which logs a vault event and
     * a deposit to the commitment, each of `ahead`, before the portal's call; `forged`: that tx
     * then calls the executor's `recover` with a portal of its own, which logs `Recovered` of the
     * withdrawal to `forged`; `behind`: it then deposits `behind` to the commitment. `held`: the
     * vault and the portal a move in lands in, `VAULT`'s unless given.
     */
    executorRun: async (
      direction: MoveDirection,
      recipientCommitment: Hex,
      {
        assets,
        deposited,
        trailing = [],
        release,
        ahead,
        forged,
        behind,
        held = { vault: VAULT, portal: VAULT_PORTAL },
      }: {
        assets: bigint[]
        deposited: bigint
        trailing?: bigint[]
        release?: { portal: Address; withdrawalId: Hex }
        ahead?: bigint
        forged?: Address
        behind?: bigint
        held?: { vault: Address; portal: Address }
      },
    ) => {
      const call = ahead === undefined ? 0 : 2
      const lead = release ? call + 1 : call
      const logged = lead + assets.length + 1 + trailing.length
      const tx = release ? releaseTx(release.portal, release.withdrawalId, logged) : mined()
      if (release) paysExecutor(tx, release.portal, call)
      const eventName = direction === "in" ? "Deposit" : "Withdraw"
      const vaultEvent = (amount: bigint, logIndex: number) =>
        vaultEvents.push({ ...tx, vault: held.vault, eventName, assets: amount, logIndex })
      const portal = direction === "in" ? held.portal : DAI_PORTAL
      if (ahead !== undefined) {
        vaultEvent(ahead, 0)
        logDeposit(tx, portal, recipientCommitment, ahead, 1)
      }
      assets.forEach((amount, i) => vaultEvent(amount, lead + i))
      const deposit = logDeposit(tx, portal, recipientCommitment, deposited, lead + assets.length)
      trailing.forEach((amount, i) => vaultEvent(amount, lead + assets.length + 1 + i))
      if (forged && release) {
        const { withdrawalId } = release
        const recovered = { withdrawalId, recipient: forged, amount: deposited }
        executorRecoveries.push({ ...tx, ...recovered, logIndex: logged + 1 })
      }
      if (behind !== undefined) logDeposit(tx, portal, recipientCommitment, behind, logged + 2)
      return { ...tx, deposit }
    },
    /** `call`, an executor recovery, which another account submits after a deposit of its own. */
    recoverAhead: async (call: L1Call, ahead: AheadDeposit) => executorRecovery(call, ahead),
    /**
     * The executor runs a swap's route in one tx: the release of `release`'s withdrawal, the
     * source vault's redeem paying `redeemed`, the destination vault's deposit taking `took` in,
     * then its portal's deposit of `deposited`. `VAULT` into `VAULT_B` unless `from` and `to` say.
     * `forged`: another account submits the release, then calls the executor's `recover` with a
     * portal of its own, which logs `Recovered` of the withdrawal to `forged`.
     */
    executorVaultSwap: async (
      recipientCommitment: Hex,
      {
        redeemed,
        took,
        deposited,
        release,
        from = VAULT,
        to = { vault: VAULT_B, portal: VAULT_B_PORTAL },
        forged,
      }: {
        redeemed: bigint
        took: bigint
        deposited: bigint
        release: { portal: Address; withdrawalId: Hex }
        from?: Address
        to?: { vault: Address; portal: Address }
        forged?: Address
      },
    ) => {
      const tx = releaseTx(release.portal, release.withdrawalId, 4)
      paysExecutor(tx, release.portal, 0)
      vaultEvents.push({
        ...tx,
        vault: from,
        eventName: "Withdraw",
        assets: redeemed,
        logIndex: 1,
      })
      vaultEvents.push({ ...tx, vault: to.vault, eventName: "Deposit", assets: took, logIndex: 2 })
      const deposit = logDeposit(tx, to.portal, recipientCommitment, deposited, 3)
      if (forged) {
        const recovered = {
          withdrawalId: release.withdrawalId,
          recipient: forged,
          amount: deposited,
        }
        executorRecoveries.push({ ...tx, ...recovered, logIndex: 5 })
      }
      return { ...tx, deposit }
    },
    /**
     * Anyone runs an older build's Sky `escrow` on `assets` DAI: it deposits `deposited` to the
     * commitment on `portal`, then logs its run.
     */
    escrowRun: async (
      escrow: Address,
      made: { portal: Address; recipientCommitment: Hex; assets: bigint; deposited: bigint },
    ) => {
      const tx = mined()
      const deposit = logDeposit(tx, made.portal, made.recipientCommitment, made.deposited, 0)
      const args = { route: 0, daiAmount: made.assets, deposited: made.deposited }
      escrowEvents.push({ ...tx, escrow, eventName: "SkyEscrowExecuted", args, logIndex: 1 })
      return { ...tx, deposit }
    },
    /** The recovery account takes `token` back from an older build's Sky `escrow`, to `target`. */
    escrowRecovery: async (escrow: Address, token: Address, target: Address) => {
      const tx = mined()
      const args = { token, target, amount: 1n }
      escrowEvents.push({ ...tx, escrow, eventName: "EscrowRecovered", args, logIndex: 0 })
      return tx
    },
    /** Any account sends `call`, an executor recovery. */
    send: async (call: L1Call) => executorRecovery(call),
    sharePrice: async () => l1.price,

    head: () => head().number,
    blockAt: (timeMs: number) => (blocks.find((b) => b.timeMs >= timeMs) ?? head()).number,
    depositIn: (portal: Address, recipientCommitment: Hex, range: BlockRange) => {
      const found = deposits.find(
        (d) =>
          isAddressEqual(d.portal, portal) &&
          d.recipientCommitment === recipientCommitment &&
          within(d.blockNumber, range),
      )
      return (
        found && { deposit: found.deposit, txHash: found.txHash, blockNumber: found.blockNumber }
      )
    },
    /** The deposit `portal` made at `inboxIndex`, and what it commits to. */
    depositAt: (portal: Address, inboxIndex: bigint) =>
      deposits.find((d) => isAddressEqual(d.portal, portal) && d.deposit.inboxIndex === inboxIndex),
    /** Tx hashes whose effects the L2 node has not indexed. */
    unread: new Set<string>(),
    /** Tx hashes of burns sent and not yet on L2, which the node lists as nothing. */
    pending: new Set<string>(),
    /** Tx hashes of burns whose epoch is not proven on L1, so they have no release arguments. */
    unproven: new Set<string>(),
    /** The releases the account sent itself, as built. */
    sentReleases: [] as L1Call[],
    /** Message keys of deposits whose L1→L2 message is not on L2 yet. */
    inTransit: new Set<string>(),
    /** The stub `commitment` gave for a secret and recipient, if it gave one. */
    knownCommitment: (secret: Fr, recipient: AztecAddress) =>
      commitments.get(commitmentKey(secret, recipient)),
    /** One stub per secret and recipient. */
    commitment: (secret: Fr, recipient: AztecAddress) => {
      const key = commitmentKey(secret, recipient)
      const known = commitments.get(key)
      if (known) return known
      const commitment = stub(0x0c, commitments.size + 1, 32)
      commitments.set(key, commitment)
      return commitment
    },
    spentOn,
    /** What the multi-step executor's recoveries paid, in the order they were made. */
    executorRecoveries: executorRecoveries as readonly (ExecutorRecovery & L1Tx)[],
    releaseIn: (portal: Address, withdrawalId: Hex, range: BlockRange) => {
      const found = spent.find(
        (s) =>
          isAddressEqual(s.portal, portal) &&
          s.withdrawalId === withdrawalId &&
          within(s.blockNumber, range),
      )
      if (!found) return undefined
      const { txHash, blockNumber, logIndex } = found
      return { txHash, blockNumber, logIndex, at: blockOf(blockNumber).timeMs }
    },
  }
  l1 satisfies MoveL1
  return Object.assign(l1, {
    client: fakeClient(l1, {
      head,
      blockOf,
      deposits,
      vaultEvents,
      transfers,
      spent,
      executorRecoveries,
      escrowEvents,
    }),
  })
}

/** What the multi-step executor's `recover` paid. */
interface ExecutorRecovery {
  withdrawalId: Hex
  recipient: Address
  amount: bigint
}

/** What an older build's Sky escrow logs. */
interface EscrowEvent extends L1Log {
  escrow: Address
  eventName: "SkyEscrowExecuted" | "EscrowRecovered"
  args: Record<string, unknown>
}

/** A token's `Transfer` of a release: from its portal to the executor, or the executor's payout. */
interface TokenTransfer extends L1Log {
  token: Address
  from: Address
  to: Address
  value: bigint
}

/** An ERC-4626 event of a vault's. */
interface VaultEvent extends L1Tx {
  vault: Address
  eventName: "Deposit" | "Withdraw"
  assets: bigint
  logIndex: number
}

interface FakeChain {
  head(): { number: bigint; timeMs: number }
  blockOf(number: bigint): { number: bigint; timeMs: number }
  deposits: readonly (FoundDeposit & {
    portal: Address
    recipientCommitment: Hex
    logIndex?: number
  })[]
  vaultEvents: readonly VaultEvent[]
  transfers: readonly TokenTransfer[]
  spent: readonly (L1Log & { portal: Address; withdrawalId: Hex })[]
  executorRecoveries: readonly (ExecutorRecovery & L1Log)[]
  escrowEvents: readonly EscrowEvent[]
}

/** What a test sets on the fake L1's contracts. */
interface FakeContracts {
  price: { shares: bigint; assets: bigint }
  routeGas: bigint
  shortDepositReads: number
  unspentReads: number
  tokens: Map<string, { symbol: string; decimals: number }>
  spentOn(portal: Address, withdrawalId: Hex): boolean
}

/** Whether a read finds `withdrawalId` spent on `portal`; a lagging node's read finds it unspent. */
function readSpent(l1: FakeContracts, portal: Address, withdrawalId: Hex): boolean {
  if (l1.unspentReads === 0) return l1.spentOn(portal, withdrawalId)
  l1.unspentReads--
  return false
}

interface Read {
  address: Address
  functionName: string
  args?: readonly unknown[]
  stateOverride?: StateOverride
}

interface EventQuery {
  address: Address | Address[]
  /** Every event of the ABI asked with, when absent. */
  eventName?: string
  args?: Record<string, unknown>
  fromBlock: bigint
  toBlock: bigint
}

type FakeClientMethod =
  | "getChainId"
  | "getBlockNumber"
  | "getBlock"
  | "getCode"
  | "estimateMaxPriorityFeePerGas"
  | "readContract"
  | "multicall"
  | "getContractEvents"
  | "simulateBlocks"

/**
 * `l1` as a viem client answers it: the reads and logs a real port sends, by contract.
 *
 * `fakeVault.l1.test.ts` holds its vault reads to a real ERC-4626. No contract test holds the rest to
 * a real EVM: LABS-166 owns that gap, and a test of those reads on an L1 sim (or a client rebuilt
 * over an ABI round-trip, as `test/oxide/pipeline/fakeL1.ts` is) closes it. What the client
 * emulates rather than reads:
 * - a token's `balanceOf` under a state override: the first entry of the override on that token;
 * - the tip simulation: success for any call to the multi-step executor with a funding override;
 * - the ETH/USD feed: a fixed answer timed at the head.
 */
function fakeClient(l1: FakeContracts, chain: FakeChain): Pick<PublicClient, FakeClientMethod> {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const isFeed = (address: string) => same(address, FEED)
  const block = ({ number, timeMs }: { number: bigint; timeMs: number }) => ({
    number,
    hash: stub(0xb1, Number(number), 32),
    timestamp: BigInt(timeMs / 1000),
    baseFeePerGas: parseGwei("10"),
  })
  const log = (tx: L1Tx, address: Address, args: Record<string, unknown>, logIndex = 0) => ({
    address,
    args,
    blockNumber: tx.blockNumber,
    blockHash: stub(0xb1, Number(tx.blockNumber), 32),
    transactionHash: tx.txHash,
    logIndex,
  })
  const read = ({ address, functionName, args = [], stateOverride }: Read): unknown => {
    switch (functionName) {
      case "latestRoundData":
        if (isFeed(address)) return [1n, 3000n * 10n ** 8n, 0n, block(chain.head()).timestamp, 1n]
        break
      case "getCurrentBlockTimestamp":
        return block(chain.head()).timestamp
      case "DAI":
      case "USDS":
        if (same(address, SKY_CONVERTER_ADAPTER)) return functionName === "DAI" ? DAI : USDS
        break
      case "asset":
        if (same(address, VAULT) || same(address, VAULT_B)) return DAI
        if (same(address, SUSDS)) return USDS
        break
      // The vault takes no fee, so a preview is its conversion.
      case "convertToAssets":
      case "previewRedeem":
        return ((args[0] as bigint) * l1.price.assets) / l1.price.shares
      case "convertToShares":
      case "previewDeposit":
        return ((args[0] as bigint) * l1.price.shares) / l1.price.assets
      case "$isWithdrawalSpent":
        return readSpent(l1, address, args[0] as Hex)
      case "symbol":
      case "decimals":
        if (functionName === "decimals" && isFeed(address)) return 8
        return l1.tokens.get(address.toLowerCase())?.[functionName]
      case "balanceOf": {
        const funded = stateOverride?.find((o) => same(o.address, address))?.stateDiff?.[0]
        return funded ? BigInt(funded.value) : 0n
      }
    }
    throw new Error(`the fake L1 reverts ${functionName} at ${address}`)
  }
  const events = ({ address, eventName, args = {}, fromBlock, toBlock }: EventQuery) => {
    const at = [address].flat()
    const within = (tx: L1Tx) => tx.blockNumber >= fromBlock && tx.blockNumber <= toBlock
    const listed = (value: string) => at.some((a) => same(a, value))
    const vaultLogs = (name: VaultEvent["eventName"]) =>
      chain.vaultEvents
        .filter((e) => e.eventName === name && listed(e.vault) && within(e))
        .map((e) => log(e, e.vault, { assets: e.assets, shares: 0n }, e.logIndex))
    switch (eventName) {
      case "Deposit": {
        if (args.recipientCommitment === undefined) return vaultLogs("Deposit")
        if (l1.shortDepositReads > 0) {
          l1.shortDepositReads--
          return []
        }
        const wanted = [args.recipientCommitment as Hex | Hex[]].flat().map((c) => c.toLowerCase())
        return chain.deposits
          .filter((d) => listed(d.portal) && wanted.includes(d.recipientCommitment) && within(d))
          .map((d) =>
            log(
              d,
              d.portal,
              {
                recipientCommitment: d.recipientCommitment,
                amount: d.deposit.amount,
                key: d.deposit.messageKey,
                index: d.deposit.inboxIndex,
              },
              d.logIndex,
            ),
          )
      }
      case "Withdraw":
        return vaultLogs("Withdraw")
      case "WithdrawalOrRefund":
        return chain.spent
          .filter((s) => listed(s.portal) && s.withdrawalId === args.nullifier && within(s))
          .map((s) =>
            log(
              s,
              s.portal,
              { flow: 0, nullifier: s.withdrawalId, executor: zeroAddress, executionAmount: 0n },
              s.logIndex,
            ),
          )
      case "Recovered":
        return chain.executorRecoveries
          .filter((r) => listed(MULTI_STEP_EXECUTOR) && r.withdrawalId === args.withdrawalId)
          .filter(within)
          .map(({ withdrawalId, recipient, amount, logIndex, ...tx }) =>
            log(tx, MULTI_STEP_EXECUTOR, { withdrawalId, recipient, amount }, logIndex),
          )
      case "Transfer":
        return chain.transfers
          .filter((t) => listed(t.token) && [args.from].flat().some((f) => same(t.from, String(f))))
          .filter(within)
          .map((t) => log(t, t.token, { from: t.from, to: t.to, value: t.value }, t.logIndex))
      case undefined:
        return chain.escrowEvents
          .filter((e) => listed(e.escrow) && within(e))
          .map((e) => ({ ...log(e, e.escrow, e.args, e.logIndex), eventName: e.eventName }))
    }
    throw new Error(`the fake L1 emits no ${eventName}`)
  }
  interface Simulated {
    blocks: {
      stateOverrides?: { address: Address; stateDiff?: unknown[] }[]
      calls: { to: Address; args: unknown[] }[]
    }[]
  }
  const simulate = ({ blocks: [simulated] }: Simulated) => {
    const [run] = simulated?.calls ?? []
    if (!run || !same(run.to, MULTI_STEP_EXECUTOR)) throw new Error("not the multi-step executor")
    if (!simulated?.stateOverrides?.[0]?.stateDiff?.[0])
      throw new Error("the simulation funds no executor")
    return [{ calls: [{ status: "success", gasUsed: l1.routeGas, data: "0x", logs: [] }] }]
  }
  // viem types each method for every call shape; the fake answers only those the port makes.
  return {
    getChainId: async () => CHAIN_ID,
    getBlockNumber: async () => chain.head().number,
    getBlock: (async ({ blockNumber }: { blockNumber?: bigint } = {}) =>
      block(
        blockNumber === undefined ? chain.head() : chain.blockOf(blockNumber),
      )) as PublicClient["getBlock"],
    // Only a Sky escrow's code is read: its factory deploys it as it first runs or is recovered.
    getCode: async ({ address }) =>
      chain.escrowEvents.some((e) => same(e.escrow, address)) ? "0x01" : undefined,
    estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
    readContract: (async (request: Read) => read(request)) as PublicClient["readContract"],
    multicall: (async ({ contracts }: { contracts: readonly Read[] }) =>
      contracts.map(read)) as unknown as PublicClient["multicall"],
    getContractEvents: (async (query: EventQuery) =>
      events(query)) as unknown as PublicClient["getContractEvents"],
    simulateBlocks: (async (request: Simulated) =>
      simulate(request)) as unknown as PublicClient["simulateBlocks"],
  }
}

export type FakeL1 = ReturnType<typeof fakeL1>

type VaultMoveRead = Parameters<typeof readVaultMove>[0]

/** A burn's release arguments; the witness and the enclave's signature are stubs no fake checks. */
export const releaseArgsOf = (burn: {
  executor: Address
  amount: bigint
  withdrawalId: Hex
  tipRecipient: Address
}): WithdrawArgs => ({
  content: {
    executor: burn.executor,
    userPayloadHash: zeroHash,
    amount: burn.amount,
    proverTip: 0n,
    randomness: 0n,
  },
  userPayload: "0x",
  relayerPayload: burn.tipRecipient,
  epochNumber: 1n,
  numCheckpointsInEpoch: 1n,
  leafIndex: 0n,
  path: [],
  checkpointNumber: 1n,
  withdrawalId: burn.withdrawalId,
  teeSignature: "0x",
})

/**
 * An account whose bridges hold `balances`, by portal, and whose claims of `l1`'s deposits credit
 * them once. A move's burn is read back once its hash leaves `l1.pending` and `l1.unread`, and has
 * release arguments once it leaves `l1.unproven`.
 */
export function fakeAccount(
  l1: FakeL1,
  balances: Record<Address, bigint> = { [DAI_PORTAL]: 1_000n },
  now: () => number = () => 1_000,
): MovesAccount {
  const held = new Map(Object.entries(balances).map(([portal, n]) => [portal.toLowerCase(), n]))
  const claimed = new Set<string>()
  /** `executor`: the L1 executor the burn's withdrawal pays. */
  const burns: { portal: string; executor: Address; burn: MoveBurn }[] = []
  let sent = 0
  const salts = new Map<string, { recipient: Fr; recovery: Fr }>()
  const address = AztecAddress.fromBigIntUnsafe(0xacn)
  const key = (b: OxideBridge) => b.portal.toLowerCase()
  const credit = (b: OxideBridge, amount: bigint) =>
    void held.set(key(b), (held.get(key(b)) ?? 0n) + amount)
  return {
    address,
    recoveryAccount: RECOVERY_ACCOUNT,
    recovery: {
      sign: async (digest) => signature(digest),
      send: async (call) => (await l1.send(call)).txHash,
    },
    sendRelease: async (build) => {
      l1.sentReleases.push(await build(TIP_RECIPIENT))
      return stub(0xe1, l1.sentReleases.length, 32)
    },
    salts: ({ nonce, skyEscrow }) => {
      const key = `${skyEscrow ? "sky" : "vault"}:${nonce}`
      const known = salts.get(key)
      if (known) return known
      const n = BigInt(2 * salts.size + 1)
      const stubbed = { recipient: new Fr(n), recovery: new Fr(n + 1n) }
      salts.set(key, stubbed)
      return stubbed
    },
    balance: async (b) => held.get(key(b)) ?? 0n,
    burn: async (request, signal) => {
      signal?.throwIfAborted()
      const n = ++sent
      const txHash = stub(0xbb, n, 32)
      credit(request.source, -request.amount)
      const { operation } = request.withdrawal.multiStep
      const vaultMove = readVaultMove(
        {
          // The executor, amount and payload are all it reads.
          finalizationData: operation as unknown as VaultMoveRead["finalizationData"],
          memo: operation.recoveryMemo ?? Buffer.alloc(0),
        },
        [request.target],
      )
      if (vaultMove) {
        burns.push({
          portal: key(request.source),
          executor: request.target,
          burn: {
            ...vaultMove,
            txHash,
            timestampMs: now(),
            withdrawalId: stub(0x1d, n, 32),
          },
        })
      }
      return { txHash, blockNumber: n }
    },
    messageReady: async (messageKey) => !l1.inTransit.has(messageKey),
    claim: async (b, deposit, signal) => {
      signal?.throwIfAborted()
      const made = l1.depositAt(b.portal as Address, deposit.inboxIndex)
      const matches =
        made?.deposit.amount === deposit.amount &&
        made.recipientCommitment === l1.knownCommitment(deposit.secret, address)
      if (!matches) throw new Error("the fake L1 holds no such deposit to this account")
      if (made.deposit.messageKey && l1.inTransit.has(made.deposit.messageKey))
        throw new Error("the fake L2 holds no such L1 to L2 message")
      const id = `${key(b)}:${deposit.inboxIndex}`
      if (claimed.has(id)) return
      claimed.add(id)
      credit(b, deposit.amount)
    },
    moveBurns: async (b) => {
      const ours = burns.filter((r) => r.portal === key(b) && !l1.pending.has(r.burn.txHash))
      const indexed = ours.filter((r) => !l1.unread.has(r.burn.txHash))
      return { burns: indexed.map((r) => r.burn), unread: indexed.length < ours.length }
    },
    releaseArgs: async ({ txHash, source, executor }, tipRecipient): Promise<WithdrawArgs> => {
      const made = burns.find((r) => r.burn.txHash === txHash && r.portal === key(source))
      if (!made) throw new Error(`the fake L2 holds no burn ${txHash}`)
      if (!isAddressEqual(made.executor, executor))
        throw new Error(`${txHash} does not withdraw through executor ${executor}`)
      if (l1.unproven.has(txHash)) throw new WalletError("move.notProven", `${txHash}: unproven`)
      const { amount, withdrawalId } = made.burn
      return releaseArgsOf({ executor, amount, withdrawalId, tipRecipient })
    },
  }
}

/** How long the fake front's burn left in flight lasts before it can no longer land. */
export const IN_FLIGHT_LIFE_MS = 60 * 60_000

/**
 * `account` as a front composes it: its burn seeds the withdrawal record under the move's key, saves
 * the hash on it, and marks it mined with the withdrawal id the burn reads back, as the burn
 * sequence and the tracker do. A `refused` burn throws before the seed; a `failed` one keeps its
 * seed as failed. An `inFlight` one goes out but is left submitting, as a node that answered it
 * dropped leaves it.
 */
export function frontAccount(
  account: MovesAccount,
  withdrawals: Pick<Withdrawals, "create" | "apply">,
  now: () => number,
  burns: "sent" | "refused" | "failed" | "inFlight" = "sent",
): MovesAccount {
  return {
    ...account,
    burn: async (request, signal) => {
      if (burns === "refused") throw new Error("the node refused the burn")
      // A cancel leaves no seed.
      signal?.throwIfAborted()
      const { withdrawalLocalId: localId, source } = request
      await withdrawals.create({
        localId,
        operationId: request.operationId,
        networkId: "sandbox",
        recipient: request.target,
        recipientProvenance: "saved-recipient",
        amount: String(request.amount),
        tokenSymbol: "DAI",
        tokenDecimals: 18,
        phase: "submitting",
        startTime: now(),
        // Marked as the move's burn, as the front seeds it.
        vaultMove: { nonce: request.nonce },
      })
      if (burns === "failed") {
        const fields = { phase: "failed" as const, failure: { code: "withdrawal.failed" as const } }
        await withdrawals.apply(localId, { type: "patch", fields })
        throw new Error("the burn failed")
      }
      const result = await account.burn(request, signal)
      if (burns === "inFlight") {
        // Sent and not yet mined, as the front leaves a move's burn a node answered dropped. Its
        // hash is cut to a field element, as a real burn's is.
        const l2TxHash = `0x00${result.txHash.slice(4)}` as const
        const expiresAtMs = now() + IN_FLIGHT_LIFE_MS
        const fields = { phase: "submitting" as const, l2TxHash, expiresAtMs }
        await withdrawals.apply(localId, { type: "patch", fields })
        throw new TxInFlightError(l2TxHash, "burn sent, not yet mined")
      }
      const mined = { l2TxHash: result.txHash, blockNumber: result.blockNumber }
      await withdrawals.apply(localId, { type: "mined", ...mined })
      const read = (await account.moveBurns(source)).burns.find((b) => b.txHash === result.txHash)
      const fields = { phase: "finalizing_l1" as const, withdrawalId: read?.withdrawalId }
      await withdrawals.apply(localId, { type: "patch", fields })
      return result
    },
  }
}

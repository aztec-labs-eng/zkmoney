// In-memory fakes of the moves' ports over one fake L1. Addresses, commitments, hashes and ids are
// stubs, never derived.
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bridgeOfTuple, type OxideBridge } from "@obsidion/core/oxide"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { isAddressEqual, type Address, type Hash, type Hex } from "viem"
import type {
  MoveDeposit,
  MoveDirection,
  MoveLimits,
  MoveQuote,
} from "../../../src/engine/moveTransition"
import type {
  BlockRange,
  BuiltBurn,
  FoundDeposit,
  L1Call,
  MoveBurn,
  MoveOutcome,
  MoveRoute,
  MoveRoutes,
  MovesAccount,
  RecoveryKeys,
  RouteHolding,
} from "../../../src/core/services/moves/types"
import { sides, type L1Tx, type MoveL1 } from "./moveRoutesContract"
import type { Withdrawals } from "../../../src/engine/withdrawals"

export const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
const SUSDS = "0x00000000000000000000000000000000000000d2" as Address
export const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458" as Address
export const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458" as Address
export const SKY_FACTORY = "0x00000000000000000000000000000000000000fa" as Address
export const RECOVERY_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
/** What every escrow's recovery commits to. */
export const COMMITMENT = `0x00${"0c".repeat(31)}` as Hex
export const RELEASE_TIP = 2n
/** The escrow tip the fake prices each way. */
export const ESCROW_TIPS: Record<MoveDirection, bigint> = { in: 1n, out: 3n }
const WAD = 10n ** 18n
/** The vault's limits every fake L1 starts with. */
export const LIMITS: MoveLimits = { maxDeposit: 10n ** 24n, maxRedeem: 10n ** 24n }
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

export type FakeEscrowHolding = RouteHolding & { rail: "skyEscrow"; escrow: { factory: Address } }

/** Sky savings on the sUSDS bridge, moved to and from DAI through escrows of `SKY_FACTORY`. */
export const SKY_HOLDING: FakeEscrowHolding = {
  id: "fea-sky-sandbox",
  rail: "skyEscrow",
  base: bridge(DAI, DAI_PORTAL, "a1"),
  held: bridge(SUSDS, SUSDS_PORTAL, "b2"),
  escrow: { factory: SKY_FACTORY },
}

const signature = (digest: Hex): Hex =>
  `0x${"5e".repeat(65 - (digest.length - 2) / 2)}${digest.slice(2)}`

export const RECOVERY_KEYS: RecoveryKeys = {
  salt: new Fr(4n),
  account: RECOVERY_ACCOUNT,
  sign: async (digest) => signature(digest),
}

interface Recovery {
  escrow: Address
  to: Address
  token: Address
}

/**
 * An L1 a test drives through `MoveL1`, which the fake ports read: blocks, portal deposits, spent
 * withdrawals, escrow runs and recoveries, plus the L2 node's index of tx effects. `send` carries
 * out only a call a fake port built.
 */
export function fakeL1(start = { number: 7n, timeMs: 1_700_000_000_000 }) {
  const blocks = [start]
  let txs = 0
  const deposits: (FoundDeposit & { portal: Address; recipientCommitment: Hex })[] = []
  const commitments = new Map<string, Hex>()
  const commitmentKey = (secret: Fr, recipient: AztecAddress) =>
    `${secret.toString()}:${recipient.toString()}`
  const spent: { portal: Address; withdrawalId: Hex }[] = []
  const runs: { escrow: Address; blockNumber: bigint; assets: bigint }[] = []
  const recoveries: (Recovery & L1Tx)[] = []
  const built = new Map<Hex, Recovery>()
  const escrows = new Map<Hex, Address>()
  const head = () => blocks[blocks.length - 1] ?? start
  const mined = () => {
    const last = head()
    blocks.push({ number: last.number + 1n, timeMs: last.timeMs + BLOCK_MS })
    return { txHash: stub(0xee, ++txs, 32) as Hash, blockNumber: head().number }
  }
  const within = (block: bigint, range: BlockRange) => block >= range.from && block <= range.to

  const l1 = {
    limits: { ...LIMITS },
    /** What `shares` of the held token redeem for. */
    price: { shares: WAD, assets: (WAD * 105n) / 100n },
    tokens: new Map<string, { symbol: string; decimals: number }>([
      [DAI.toLowerCase(), { symbol: "DAI", decimals: 18 }],
      [SUSDS.toLowerCase(), { symbol: "sUSDS", decimals: 18 }],
    ]),

    mine: async () => {
      mined()
      return head()
    },
    deposit: async (portal: Address, recipientCommitment: Hex, amount: bigint) => {
      const tx = mined()
      const deposit: MoveDeposit = {
        inboxIndex: BigInt(deposits.length),
        amount,
        messageKey: stub(0x4d, deposits.length, 32),
        at: head().timeMs,
      }
      deposits.push({ ...tx, deposit, portal, recipientCommitment })
      return { ...tx, deposit }
    },
    release: async (portal: Address, withdrawalId: Hex) => {
      spent.push({ portal, withdrawalId })
      return mined()
    },
    /** `assets` stands in for the vault's figure on the run's receipt. */
    run: async (burn: BuiltBurn<"skyEscrow">, assets = 1n) => {
      const tx = mined()
      runs.push({ escrow: burn.escrow.address, blockNumber: tx.blockNumber, assets })
      return { ...tx, assets }
    },
    send: async (call: L1Call) => {
      const recovery = built.get(call.data)
      if (!recovery || !isAddressEqual(call.to, recovery.escrow))
        throw new Error("the fake L1 runs only calls a fake port built")
      const tx = mined()
      recoveries.push({ ...recovery, ...tx })
      return tx
    },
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
    unindexed: new Set<string>(),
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
    spentOn: (portal: Address, withdrawalId: Hex) =>
      spent.some((s) => isAddressEqual(s.portal, portal) && s.withdrawalId === withdrawalId),
    escrowOutcome: (
      escrow: Address,
      token: Address,
      range: BlockRange,
    ): MoveOutcome | undefined => {
      const ran = runs.find((r) => isAddressEqual(r.escrow, escrow) && within(r.blockNumber, range))
      if (ran) return { kind: "ran", assets: ran.assets }
      const back = recoveries.find(
        (r) =>
          isAddressEqual(r.escrow, escrow) &&
          isAddressEqual(r.token, token) &&
          within(r.blockNumber, range),
      )
      return back && { kind: "recovered", ...back }
    },
    /** The escrow a move of `nonce` pays, one stub per nonce. */
    escrowFor: (nonce: Hex) => {
      const known = escrows.get(nonce)
      if (known) return known
      const escrow = stub(0xec, escrows.size + 1, 20) as Address
      escrows.set(nonce, escrow)
      return escrow
    },
    /** A call that, sent, recovers `recovery.escrow`'s token to `recovery.to`. */
    recoveryCall: (recovery: Recovery): L1Call => {
      const data = stub(0x7e, built.size + 1, 36)
      built.set(data, recovery)
      return { to: recovery.escrow, data }
    },
  }
  return l1 satisfies MoveL1
}

export type FakeL1 = ReturnType<typeof fakeL1>

export interface FakeEscrowRoute extends MoveRoute {
  factory: Address
}

export interface FakeEscrowQuote extends MoveQuote {
  escrowTip: bigint
}

/** The Sky escrow rail's fake over `l1`. */
export function fakeEscrowRoutes(
  l1: FakeL1,
): MoveRoutes<FakeEscrowHolding, FakeEscrowRoute, FakeEscrowQuote> {
  return {
    rail: "skyEscrow",
    read: async ({ base, held, escrow }) => ({
      base: { portal: base.portal as Address, token: base.underlying as Address },
      held: { portal: held.portal as Address, token: held.underlying as Address },
      factory: escrow.factory,
    }),
    quote: async (_route, direction, amount) => {
      const routed = amount - RELEASE_TIP - ESCROW_TIPS[direction]
      return {
        routed,
        relayerTip: RELEASE_TIP,
        conversionOut: routed,
        conversionMinOut: routed,
        expectedOut: routed,
        minOut: routed - routed / 100n,
        escrowTip: ESCROW_TIPS[direction],
      }
    },
    build: (route, args, quote) => {
      const address = l1.escrowFor(args.nonce)
      return {
        rail: "skyEscrow",
        escrow: { factory: route.factory, address, tip: quote.escrowTip },
        target: address,
        withdrawal: {
          escrow: {
            escrow: EthAddress.fromString(address),
            userPayload: Buffer.alloc(0),
            l1Operation: {
              target: EthAddress.fromString(route.factory),
              payoutToken: EthAddress.fromString(route.base.token),
              calldata: Buffer.alloc(0),
              condition: L1OperationCondition.immediate(),
            },
            memo: {
              sky: {
                route: args.direction === "in" ? SkyRoute.Stake : SkyRoute.Unstake,
                recipientCommitment: args.recipientCommitment,
                recoveryCommitment: COMMITMENT,
                relayerTip: quote.escrowTip,
                nonce: args.nonce,
                factory: route.factory,
              },
            },
            withdrawalFee: 0n,
          },
        },
      }
    },
    commitment: async (secret, recipient) => l1.commitment(secret, recipient),
    findDeposit: async (route, direction, recipientCommitment, range, signal) => {
      signal?.throwIfAborted()
      return l1.depositIn(sides(route, direction).destination.portal, recipientCommitment, range)
    },
    withdrawalSpent: async (route, direction, withdrawalId) =>
      l1.spentOn(sides(route, direction).source.portal, withdrawalId),
    outcome: async (route, move, range, signal) => {
      signal?.throwIfAborted()
      return l1.escrowOutcome(move.escrow.address, sides(route, move.direction).source.token, range)
    },
    owns: (route, burn): burn is MoveBurn<"skyEscrow"> =>
      burn.rail === "skyEscrow" && isAddressEqual(burn.escrow.factory, route.factory),
    recover: async (route, move, _keys, to) =>
      l1.recoveryCall({
        escrow: l1.escrowFor(move.nonce),
        to,
        token: sides(route, move.direction).source.token,
      }),
    limits: async () => l1.limits,
    assetsOf: async (_route, amount) => (amount * l1.price.assets) / l1.price.shares,
    token: async (address) => {
      const facts = l1.tokens.get(address.toLowerCase())
      if (!facts) throw new Error(`the fake L1 has no token ${address}`)
      return facts
    },
    head: async () => l1.head(),
    blockAt: async (timeMs) => l1.blockAt(timeMs),
  }
}

/**
 * An account whose bridges hold `balances`, by portal, and whose claims of `l1`'s deposits credit
 * them once. A burn into an escrow is read back as that escrow's move once its hash leaves
 * `l1.unindexed`.
 */
export function fakeAccount(
  l1: FakeL1,
  balances: Record<Address, bigint> = { [DAI_PORTAL]: 1_000n },
  now: () => number = () => 1_000,
): MovesAccount {
  const held = new Map(Object.entries(balances).map(([portal, n]) => [portal.toLowerCase(), n]))
  const claimed = new Set<string>()
  const burns: { portal: string; burn: MoveBurn }[] = []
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
    salts: (nonce, rail) => {
      const saltKey = `${nonce}:${rail}`
      const known = salts.get(saltKey)
      if (known) return known
      const n = BigInt(2 * salts.size + 1)
      const stubbed = { recipient: new Fr(n), recovery: new Fr(n + 1n) }
      salts.set(saltKey, stubbed)
      return stubbed
    },
    balance: async (b) => held.get(key(b)) ?? 0n,
    burn: async (request) => {
      const n = ++sent
      const txHash = stub(0xbb, n, 32)
      credit(request.source, -request.amount)
      const memo = request.withdrawal.escrow?.memo
      if (memo && "sky" in memo) {
        const { sky } = memo
        const escrow = { factory: sky.factory, address: request.target, tip: sky.relayerTip }
        burns.push({
          portal: key(request.source),
          burn: {
            rail: "skyEscrow",
            escrow,
            txHash,
            timestampMs: now(),
            withdrawalId: stub(0x1d, n, 32),
            amount: request.amount,
            nonce: sky.nonce,
            recipientCommitment: sky.recipientCommitment,
          },
        })
      }
      return { txHash, blockNumber: n }
    },
    claim: async (b, deposit, signal) => {
      signal?.throwIfAborted()
      const made = l1.depositAt(b.portal as Address, deposit.inboxIndex)
      const matches =
        made?.deposit.messageKey === deposit.messageKey &&
        made.deposit.amount === deposit.amount &&
        made.recipientCommitment === l1.knownCommitment(deposit.secret, address)
      if (!matches) throw new Error("the fake L1 holds no such deposit to this account")
      const id = `${key(b)}:${deposit.inboxIndex}`
      if (claimed.has(id)) return
      claimed.add(id)
      credit(b, deposit.amount)
    },
    moveBurns: async (b, rail) => {
      const ours = burns.filter((r) => r.portal === key(b) && r.burn.rail === rail)
      const indexed = ours.filter((r) => !l1.unindexed.has(r.burn.txHash))
      return { burns: indexed.map((r) => r.burn), unindexed: indexed.length < ours.length }
    },
  }
}

/**
 * `account` as a front composes it: its burn seeds the withdrawal record under the move's key, saves
 * the hash on it, and marks it mined with the withdrawal id the burn reads back, as the burn
 * sequence and the tracker do. A `refused` burn throws before the seed; a `failed` one keeps its
 * seed as failed.
 */
export function frontAccount(
  account: MovesAccount,
  withdrawals: Pick<Withdrawals, "create" | "apply">,
  now: () => number,
  burns: "sent" | "refused" | "failed" = "sent",
): MovesAccount {
  return {
    ...account,
    burn: async (request, onTxHash) => {
      if (burns === "refused") throw new Error("the node refused the burn")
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
      })
      if (burns === "failed") {
        const fields = { phase: "failed" as const, failure: { code: "withdrawal.failed" as const } }
        await withdrawals.apply(localId, { type: "patch", fields })
        throw new Error("the burn failed")
      }
      const result = await account.burn(request, onTxHash)
      const mined = { l2TxHash: result.txHash, blockNumber: result.blockNumber }
      await withdrawals.apply(localId, { type: "mined", ...mined })
      const read = (await account.moveBurns(source, "skyEscrow")).burns.find(
        (b) => b.txHash === result.txHash,
      )
      const fields = { phase: "finalizing_l1" as const, withdrawalId: read?.withdrawalId }
      await withdrawals.apply(localId, { type: "patch", fields })
      return result
    },
  }
}

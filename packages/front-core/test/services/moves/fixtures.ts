// In-memory fakes of the moves' ports over one fake L1. Addresses, commitments, hashes and ids are
// stubs, never derived.
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bridgeOfTuple, type OxideBridge } from "@obsidion/core/oxide"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { isAddressEqual, type Address, type Hash, type Hex } from "viem"
import type { MoveLimits, MoveQuote, MoveRail } from "../../../src/engine/moveTransition"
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
import type { L1Tx, MoveL1 } from "./moveRoutesContract"

export const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
const SUSDS = "0x00000000000000000000000000000000000000d2" as Address
export const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458" as Address
export const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458" as Address
export const SKY_FACTORY = "0x00000000000000000000000000000000000000fa" as Address
export const RECOVERY_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
/** What every escrow's recovery commits to. */
export const COMMITMENT = `0x00${"0c".repeat(31)}` as Hex
export const RELEASE_TIP = 2n
export const ESCROW_TIP = 1n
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

/** The deposit secret and recovery salt each rail derives from a nonce. */
export const SALTS: Record<MoveRail, { recipient: Fr; recovery: Fr }> = {
  executor: { recipient: new Fr(1n), recovery: new Fr(2n) },
  skyEscrow: { recipient: new Fr(3n), recovery: new Fr(4n) },
}

const signature = (digest: Hex): Hex =>
  `0x${"5e".repeat(65 - (digest.length - 2) / 2)}${digest.slice(2)}`

export const RECOVERY_KEYS: RecoveryKeys = {
  salt: SALTS.skyEscrow.recovery,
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
 * withdrawals, escrow runs and recoveries. `send` carries out only a call a fake port built.
 */
export function fakeL1(start = { number: 7n, timeMs: 1_700_000_000_000 }) {
  const blocks = [start]
  let txs = 0
  const deposits: (FoundDeposit & { portal: Address; recipientCommitment: Hex })[] = []
  const spent: { portal: Address; withdrawalId: Hex }[] = []
  const runs: { escrow: Address; blockNumber: bigint }[] = []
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
    /** What one whole share redeems for, in 18 decimals. */
    sharePrice: WAD,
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
      const deposit = {
        inboxIndex: BigInt(deposits.length),
        amount,
        messageKey: stub(0x4d, deposits.length, 32),
      }
      deposits.push({ ...tx, deposit, portal, recipientCommitment })
      return tx
    },
    release: async (portal: Address, withdrawalId: Hex) => {
      spent.push({ portal, withdrawalId })
      return mined()
    },
    run: async (burn: BuiltBurn<"skyEscrow">) => {
      const tx = mined()
      runs.push({ escrow: burn.escrow.address, blockNumber: tx.blockNumber })
      return tx
    },
    send: async (call: L1Call) => {
      const recovery = built.get(call.data)
      if (!recovery || !isAddressEqual(call.to, recovery.escrow))
        throw new Error("the fake L1 runs only calls a fake port built")
      const tx = mined()
      recoveries.push({ ...recovery, ...tx })
      return tx
    },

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
    spentOn: (portal: Address, withdrawalId: Hex) =>
      spent.some((s) => isAddressEqual(s.portal, portal) && s.withdrawalId === withdrawalId),
    escrowOutcome: (escrow: Address, range: BlockRange): MoveOutcome | undefined => {
      const ran = runs.some((r) => isAddressEqual(r.escrow, escrow) && within(r.blockNumber, range))
      if (ran) return { kind: "ran" }
      const back = recoveries.find(
        (r) => isAddressEqual(r.escrow, escrow) && within(r.blockNumber, range),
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
  const commitments = new Map<string, Hex>()
  return {
    read: async ({ base, held, escrow }) => ({
      base: { portal: base.portal as Address, token: base.underlying as Address },
      held: { portal: held.portal as Address, token: held.underlying as Address },
      factory: escrow.factory,
    }),
    quote: async (_route, _direction, amount) => {
      const routed = amount - RELEASE_TIP - ESCROW_TIP
      return {
        routed,
        relayerTip: RELEASE_TIP,
        conversionOut: routed,
        conversionMinOut: routed,
        expectedOut: routed,
        minOut: routed - routed / 100n,
        escrowTip: ESCROW_TIP,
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
    commitment: async (secret, recipient) => {
      const key = `${secret.toString()}:${recipient.toString()}`
      const known = commitments.get(key)
      if (known) return known
      const commitment = stub(0x0c, commitments.size + 1, 32)
      commitments.set(key, commitment)
      return commitment
    },
    findDeposit: async (route, direction, recipientCommitment, range) =>
      l1.depositIn(
        direction === "in" ? route.held.portal : route.base.portal,
        recipientCommitment,
        range,
      ),
    released: async (route, direction, withdrawalId) =>
      l1.spentOn(direction === "in" ? route.base.portal : route.held.portal, withdrawalId),
    outcome: async (_route, move, range) => l1.escrowOutcome(move.escrow.address, range),
    owns: (route, burn): burn is MoveBurn<"skyEscrow"> =>
      burn.rail === "skyEscrow" && isAddressEqual(burn.escrow.factory, route.factory),
    recover: async (route, move, _keys, to) =>
      l1.recoveryCall({ escrow: move.escrow.address, to, token: route.base.token }),
    limits: async () => l1.limits,
    assetsOf: async (_route, amount) => (amount * l1.sharePrice) / WAD,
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
 * An account whose bridges hold `balances`, by portal, and whose claims credit them once. A burn
 * into an escrow is read back as that escrow's move.
 */
export function fakeAccount(
  l1: FakeL1,
  balances: Record<Address, bigint> = { [DAI_PORTAL]: 1_000n },
  now: () => number = () => 1_000,
): MovesAccount {
  const held = new Map(Object.entries(balances).map(([portal, n]) => [portal.toLowerCase(), n]))
  const claimed = new Set<string>()
  const burns: { portal: string; burn: MoveBurn }[] = []
  const key = (b: OxideBridge) => b.portal.toLowerCase()
  const credit = (b: OxideBridge, amount: bigint) =>
    void held.set(key(b), (held.get(key(b)) ?? 0n) + amount)
  return {
    address: AztecAddress.fromBigIntUnsafe(0xacn),
    recoveryAccount: RECOVERY_ACCOUNT,
    recovery: {
      sign: async (digest) => signature(digest),
      send: async (call) => (await l1.send(call)).txHash,
    },
    salts: (_nonce, rail) => SALTS[rail],
    balance: async (b) => held.get(key(b)) ?? 0n,
    async burn(request, onTxHash) {
      const n = burns.length + 1
      const txHash = stub(0xbb, n, 32)
      await onTxHash(txHash)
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
    async claim(b, deposit) {
      const id = `${key(b)}:${deposit.inboxIndex}`
      if (claimed.has(id)) return
      claimed.add(id)
      credit(b, deposit.amount)
    },
    moveBurns: async (b, rail) =>
      burns.filter((r) => r.portal === key(b) && r.burn.rail === rail).map((r) => r.burn),
  }
}

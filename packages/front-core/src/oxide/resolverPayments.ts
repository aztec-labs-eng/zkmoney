/**
 * Resolver payments, found and published by the wallet.
 *
 * A sender who pays a tag through the ENS resolver funds an address the resolver derived for one
 * `(day, nonce)`: an ECDH salt between the resolver's key and the account's registered stealth key,
 * where `day` is the L1 block's UTC day and the nonce counts up from 0 per account and day, one per
 * resolve. The ECDH is symmetric, so the wallet derives the same addresses from its own key. The
 * scan reads the ones the resolver could have handed out, records a funded one as an incoming
 * deposit and owes its broadcast: the resolver does not publish the addresses it hands out.
 *
 * The record carries the salt and the full origin, so the pipeline claims and publishes it like any
 * other, and the event its broadcast sends is pinned to it by salt rather than recorded again.
 */

import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import type { Address, Hex, PublicClient } from "viem"
import { MAX_NONCE } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  buildDepositIntent,
  deriveSelfSipaSecret,
  epochDay,
  readAccountResolution,
  isIntentGeneration,
  readDepositSIPAImplementation,
  selfSipaNonce,
  computeStealthRecipientHash,
  deriveSharedSecret,
  type SipaK1Point,
} from "@obsidion/sdk"
import { sipaFactoryFor, sipaGenerations } from "@obsidion/core/oxide"
import { logger } from "../utils/logger"

import { computeSIPAAddress } from "@obsidion/l1-contracts/sipa_address.js"
import { computeIntentSIPAAddress } from "@obsidion/l1-contracts/intent_sipa_address.js"
import type { SipaDeposit, SipaDepositFields } from "../engine/deposits/sipaDeposits"
import { isNativeEth, NATIVE_ETH, type SipaFundingToken } from "./sipaFunding"

/**
 * Nonces per day the window reads, every one of them whether or not a later one was paid. Every
 * resolve takes a nonce, paid or not, and a lookup is free, so any number of unpaid ones can come
 * before a payment. Settings recovery searches the nonces past it.
 */
export const RESOLVER_MAX_NONCES_PER_DAY = 60

/** Chain days the window reads, today included. A payment older than that has no record. */
export const RESOLVER_LOOKBACK_DAYS = 24

/**
 * Window addresses one scan pass reads the balances of, at most: one deployment's look-back at the
 * per-day bound. It keeps each pass's balance reads fixed however many deployments the window spans.
 */
export const RESOLVER_READS_PER_PASS = RESOLVER_LOOKBACK_DAYS * RESOLVER_MAX_NONCES_PER_DAY

/** The oxide gateway resolves every name to a resweepable address. */
const RESOLVER_RESWEEPABLE = true

const DAY_MS = 86_400_000

/** A deployment an address of this account's commits to. */
export interface SipaDeployment {
  portal: Address
  /** The deposit factory. */
  sipaFactory: Address
  /** `account` for the intent factory, whose addresses also commit to the rollup version and table. */
  protocol: "account" | "factory"
  /** The ForwardingTable every address the resolver hands out commits to. */
  forwardingTable: Address
  /** The factory's deposit implementation, which every address the resolver hands out clones. */
  implementation: Address
  /** The rollup version the account's user record names. */
  rollupVersion: bigint
  /** The account the name registry records, which the recovery commitment binds. */
  recoveryAccount: Address
  accountFactory: Address
  /** Tokens a SIPA on this deployment is swept in, the credited one first. */
  tokens: readonly SipaFundingToken[]
}

/** A deployment whose resolver can hand out this account's addresses. */
export interface ResolverDeployment extends SipaDeployment {
  /** The resolver operator's key, the ECDH counterparty. */
  resolverPublicKey: SipaK1Point
}

/** The pinned deployment the wallet hands out its own addresses on, if they bind a recovery account. */
export function selfDeployment(
  tuple: OxideEnvTuple,
  implementation: Address,
  recoveryAccount: Address,
  tokens: readonly SipaFundingToken[],
): SipaDeployment | undefined {
  const { forwardingTable, accountFactory } = tuple
  const sipaFactory = sipaFactoryFor(tuple, "deposit")
  if (
    tuple.sipaRecoveryProtocol !== "account" ||
    !forwardingTable ||
    !accountFactory ||
    !sipaFactory
  )
    return
  return {
    portal: tuple.portal as Address,
    sipaFactory: sipaFactory as Address,
    protocol: isIntentGeneration(tuple) ? "account" : "factory",
    forwardingTable: forwardingTable as Address,
    accountFactory: accountFactory as Address,
    implementation,
    rollupVersion: BigInt(tuple.rollupVersion),
    recoveryAccount,
    tokens,
  }
}

/** A profile deployment the resolver might serve, with the tokens its SIPAs take. */
export interface ResolverDeploymentSource {
  tuple: OxideEnvTuple
  tokens: readonly [SipaFundingToken, ...SipaFundingToken[]]
}

const sameKey = (a: SipaK1Point, b: SipaK1Point) => a.x === b.x && a.y === b.y

/**
 * The deployments whose resolver can hand out addresses for `recoveryAccount`: per metadata
 * registry, the account's user record names one operator, and that operator's forwarding table names
 * the profile deployment its addresses route through. A record bound to another key or L2 account
 * derives addresses this wallet could never claim, so it is skipped.
 *
 * Every SIPA set the manifest lists for that deployment is served, not only the one the table names:
 * an address handed out before the set was replaced in place still commits to the earlier set. A
 * table outside the profile serves every set of the registry's deployments, so an address on a set
 * the manifest lists late is found once it is listed, within the look-back. Each set is served on
 * its factory's deposit implementation and on the one the manifest pins, which differ after an
 * implementation-only re-point.
 *
 * A failed implementation read throws only for the set the table names. Another set is served on
 * its pinned implementation alone, or skipped, so one retired factory cannot hide the current set.
 */
export async function readResolverDeployments(deps: {
  publicClient: PublicClient
  sources: readonly ResolverDeploymentSource[]
  recoveryAccount: Address
  recipient: AztecAddress
  stealthPublicKey: SipaK1Point
}): Promise<ResolverDeployment[]> {
  const registries = [
    ...new Set(
      deps.sources.flatMap((s) =>
        s.tuple.accountMetadataRegistry ? [s.tuple.accountMetadataRegistry.toLowerCase()] : [],
      ),
    ),
  ] as Address[]
  if (registries.length === 0) return []
  const sets = deps.sources.flatMap((source) =>
    sipaGenerations(source.tuple).map((generation) => ({ source, generation })),
  )
  // Each set's deposit implementation is read beside the account's records rather than after them,
  // which name the table. Only the sets served are awaited.
  const implementations = sets.map(({ generation }) =>
    readDepositSIPAImplementation(deps.publicClient, generation).then(
      (value) => ({ ok: true as const, value }),
      (reason: unknown) => ({ ok: false as const, reason }),
    ),
  )
  const resolutions = await Promise.all(
    registries.map((registry) =>
      readAccountResolution(deps.publicClient, registry, deps.recoveryAccount),
    ),
  )
  const out: ResolverDeployment[] = []
  const served = new Set<string>()
  for (const [i, registry] of registries.entries()) {
    const resolution = resolutions[i]
    if (!resolution) continue
    if (
      !sameKey(resolution.publicKey, deps.stealthPublicKey) ||
      resolution.l2Address.toLowerCase() !== deps.recipient.toString().toLowerCase()
    ) {
      logger.warn(`[resolverPayments] the user record in ${registry} is bound to another key`)
      continue
    }
    const table = resolution.operator.forwardingTable.toLowerCase()
    const named = sets.find(({ generation }) => generation.forwardingTable?.toLowerCase() === table)
    if (!named)
      logger.warn(`[resolverPayments] the resolver routes through ${table}, outside this profile`)
    for (const [index, { source, generation }] of sets.entries()) {
      if (
        named
          ? source !== named.source
          : source.tuple.accountMetadataRegistry?.toLowerCase() !== registry
      )
        continue
      const sipaFactory = sipaFactoryFor(generation, "deposit")
      const { accountFactory } = source.tuple
      if (!sipaFactory || !generation.forwardingTable || !accountFactory) continue
      const pointer = await implementations[index]!
      if (!pointer.ok && named?.generation === generation) throw pointer.reason
      if (!pointer.ok)
        logger.warn(`[resolverPayments] the implementation read of ${sipaFactory} failed`)
      const pinned = generation.depositSIPAImplementation as Address | undefined
      for (const implementation of [
        ...(pointer.ok ? [pointer.value] : []),
        ...(pinned ? [pinned] : []),
      ]) {
        const key = [sipaFactory, generation.forwardingTable, implementation]
          .join(":")
          .toLowerCase()
        if (served.has(key)) continue
        served.add(key)
        out.push({
          portal: source.tuple.portal as Address,
          sipaFactory: sipaFactory as Address,
          protocol: isIntentGeneration(generation) ? "account" : "factory",
          forwardingTable: generation.forwardingTable as Address,
          implementation,
          rollupVersion: resolution.rollupVersion,
          resolverPublicKey: resolution.operator.resolverPublicKey,
          recoveryAccount: deps.recoveryAccount,
          accountFactory: accountFactory as Address,
          tokens: source.tokens,
        })
      }
    }
  }
  return out
}

/** The wallet keys a derivation needs. */
export interface ResolverPaymentKeys {
  /** The registered stealth scalar (`deriveStealthKey(masterSecret).scalar`). */
  stealthScalar: bigint
  /** The wallet-only key its own addresses' salts hash from (`deriveSelfSipaKey`). */
  selfSipaKey: Fr
  recipient: AztecAddress
}

/**
 * How a window numbers a day's addresses and salts them, the `resweepable` flag their CREATE2
 * commits to, and how far past the last used slot it looks.
 */
export interface SipaSlots<D extends SipaDeployment> {
  salt(deployment: D, keys: ResolverPaymentKeys, day: number, nonce: number): Fr
  nonce(slot: number): number
  resweepable: boolean
  lookahead: number
  /** Slots a day ever reaches; bounds derivation and the call size. */
  perDay: number
}

/**
 * The resolver's: an ECDH salt, nonces counting up from 0. Lookups spend nonces unpaid, so a day's
 * window is every nonce up to the bound, not a few past the last one paid.
 */
export const RESOLVER_SLOTS: SipaSlots<ResolverDeployment> = {
  salt: (d, keys, day, nonce) =>
    deriveSharedSecret(d.resolverPublicKey, keys.stealthScalar, day, nonce),
  nonce: (slot) => slot,
  resweepable: RESOLVER_RESWEEPABLE,
  lookahead: RESOLVER_MAX_NONCES_PER_DAY,
  perDay: RESOLVER_MAX_NONCES_PER_DAY,
}

/** The wallet's own (`SipaSelfResolver`): a salt from the self-SIPA key, nonces counting down. */
export const SELF_SLOTS: SipaSlots<SipaDeployment> = {
  salt: (_, keys, day, nonce) => deriveSelfSipaSecret(keys.selfSipaKey, day, nonce),
  nonce: (slot) => selfSipaNonce(slot),
  // `SELF_BROADCAST_RESWEEPABLE`, which a test pins: the hand-out's address commits to it.
  resweepable: true,
  // An address is broadcast only once paid, so a fresh device finds this many unpaid ones a day.
  lookahead: 15,
  perDay: Infinity,
}

/** An address the resolver or the wallet hands out at `(day, nonce)`, with what its record needs. */
export interface ResolverCandidate {
  deployment: SipaDeployment
  day: number
  nonce: number
  sipaAddress: Address
  messageSecret: string
  recipientHash: string
  origin: NonNullable<SipaDeposit["origin"]>
}

/** The address of `salt` at `(day, nonce)` on `deployment`, derived offline. */
async function deriveCandidate(
  deployment: SipaDeployment,
  keys: ResolverPaymentKeys,
  day: number,
  nonce: number,
  salt: Fr,
  resweepable: boolean,
): Promise<ResolverCandidate> {
  const recipientHash = await computeStealthRecipientHash(salt, keys.recipient)
  const recoveryCommitment = deriveRecoveryCommitment(
    salt,
    EthAddress.fromString(deployment.recoveryAccount),
  )
  const { intentHash } = buildDepositIntent({
    implementation: deployment.implementation,
    recipientCommitment: recipientHash.toString() as Hex,
  })
  const common = {
    sipaFactory: EthAddress.fromString(deployment.sipaFactory),
    implementation: EthAddress.fromString(deployment.implementation),
    intentHash: Buffer.from(intentHash.slice(2), "hex"),
    recoveryCommitment,
    resweepable,
  }
  const sipaAddress = (
    deployment.protocol === "account"
      ? computeIntentSIPAAddress({
          ...common,
          forwardingTable: EthAddress.fromString(deployment.forwardingTable),
          rollupVersion: deployment.rollupVersion,
        })
      : computeSIPAAddress(common)
  ).toString() as Address
  return {
    deployment,
    day,
    nonce,
    sipaAddress,
    messageSecret: salt.toString(),
    recipientHash: recipientHash.toString(),
    origin: {
      ...(deployment.protocol === "account"
        ? { protocol: "account", rollupVersion: deployment.rollupVersion.toString() }
        : { protocol: "factory" }),
      sipaFactory: deployment.sipaFactory,
      implementation: deployment.implementation,
      intentHash,
      resweepable,
      accountFactory: deployment.accountFactory,
      forwardingTable: deployment.forwardingTable,
      recoveryAccount: deployment.recoveryAccount,
      recoveryCommitment: recoveryCommitment.toString() as Hex,
    },
  }
}

/**
 * The addresses `slots` could have handed out over the last `lookback` chain days, by default
 * {@link RESOLVER_LOOKBACK_DAYS}. Per deployment and day, the window is every slot up to
 * `slots.lookahead` past the highest one with a record or among the `known` salts: a slot below
 * that was handed out and may still be paid. A recorded address is the scan's to follow, so it is
 * left out. Derivations are kept for the days the window still covers.
 */
export function createResolverWindow<D extends SipaDeployment>(
  slots: SipaSlots<D>,
): (
  keys: ResolverPaymentKeys,
  deployments: readonly D[],
  records: readonly SipaDeposit[],
  now: number,
  known?: ReadonlySet<string>,
  lookback?: number,
) => Promise<ResolverCandidate[]> {
  const derived = new Map<string, ResolverCandidate>()
  return async (
    keys,
    deployments,
    records,
    now,
    known = new Set(),
    lookback = RESOLVER_LOOKBACK_DAYS,
  ) => {
    const today = epochDay(Math.floor(now / 1000))
    const days = Array.from({ length: Math.min(lookback, today + 1) }, (_, i) => today - i)
    for (const key of derived.keys()) {
      if (!days.includes(Number(key.split(":")[0]))) derived.delete(key)
    }
    const addresses = new Set(records.map((r) => r.sipaAddress.toLowerCase()))
    // Every account of one master secret shares its salts: only this account's records count.
    const account = keys.recipient.toString().toLowerCase()
    const secrets = new Set([
      ...known,
      ...records.flatMap((r) =>
        r.messageSecret && r.recipientL2Address?.toLowerCase() === account
          ? [r.messageSecret.toLowerCase()]
          : [],
      ),
    ])
    const recorded = (c: ResolverCandidate) =>
      addresses.has(c.sipaAddress.toLowerCase()) || secrets.has(c.messageSecret.toLowerCase())
    const out: ResolverCandidate[] = []
    for (const deployment of deployments) {
      // Every input to the address but its slot; the day leads, the window prunes by it.
      const inputs = `${keys.recipient}:${JSON.stringify(deployment, (_, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v,
      )}`.toLowerCase()
      for (const day of days) {
        let end = slots.lookahead
        for (let slot = 0; slot < Math.min(end, slots.perDay); slot++) {
          const nonce = slots.nonce(slot)
          const key = `${day}:${nonce}:${inputs}`
          let found = derived.get(key)
          if (!found) {
            const salt = slots.salt(deployment, keys, day, nonce)
            found = await deriveCandidate(deployment, keys, day, nonce, salt, slots.resweepable)
            derived.set(key, found)
          }
          if (recorded(found)) end = slot + 1 + slots.lookahead
          else out.push(found)
        }
      }
    }
    return out
  }
}

/**
 * How many chain days {@link createResolverWindow} looks back for an account: by default
 * {@link RESOLVER_LOOKBACK_DAYS}. The resolver hands out no address before the account's first
 * deployment, so after reads that found none, the days start the day before the last of them. A
 * read counts only with `chainTime`, L1's clock in ms: the device's may be ahead.
 */
export function createResolverLookback(): (
  account: string,
  deployed: boolean,
  chainTime: number | undefined,
) => number {
  const served = new Set<string>()
  /** The chain day of each account's last read before its first deployment. */
  const unserved = new Map<string, number>()
  return (account, deployed, chainTime) => {
    if (deployed) served.add(account)
    if (chainTime === undefined) return RESOLVER_LOOKBACK_DAYS
    const today = epochDay(Math.floor(chainTime / 1000))
    if (!served.has(account)) unserved.set(account, today)
    const last = unserved.get(account)
    if (last === undefined) return RESOLVER_LOOKBACK_DAYS
    // One day of slack: the L1 node that read no deployment may trail the resolver's.
    return Math.min(RESOLVER_LOOKBACK_DAYS, Math.max(0, today - last) + 2)
  }
}

/**
 * Picks the window addresses each scan pass reads, at most `budget`: those never read first, then
 * those read longest ago, each group in window order. A window over budget is read in turns, so each
 * address is read within `ceil(size / budget)` passes.
 */
export function createResolverPassReads(
  budget = RESOLVER_READS_PER_PASS,
): (candidates: readonly ResolverCandidate[]) => ResolverCandidate[] {
  const readAt = new Map<string, number>()
  let pass = 0
  return (candidates) => {
    pass += 1
    const keyed = candidates.map((c) => ({ c, key: c.sipaAddress.toLowerCase() }))
    const live = new Set(keyed.map(({ key }) => key))
    for (const key of readAt.keys()) if (!live.has(key)) readAt.delete(key)
    const picked = keyed
      .map((entry, i) => ({ ...entry, i, at: readAt.get(entry.key) ?? 0 }))
      .sort((a, b) => a.at - b.at || a.i - b.i)
      .slice(0, budget)
    for (const { key } of picked) readAt.set(key, pass)
    return picked.sort((a, b) => a.i - b.i).map(({ c }) => c)
  }
}

/**
 * The address `sipa` among those `slots` hands out on `deployments`, searched offline from chain
 * day `fromDay` to `toDay`, past the slots in `records` and the account's `SIPA` event `salts`.
 */
export async function findSlot<D extends SipaDeployment>(
  slots: SipaSlots<D>,
  keys: ResolverPaymentKeys,
  deployments: readonly D[],
  sipa: Address,
  records: readonly SipaDeposit[],
  salts: ReadonlySet<string>,
  fromDay: number,
  toDay: number,
): Promise<ResolverCandidate | undefined> {
  const days = toDay - fromDay + 1
  const all = await createResolverWindow(slots)(
    keys,
    deployments,
    records,
    toDay * DAY_MS,
    salts,
    days,
  )
  return all.find((c) => c.sipaAddress.toLowerCase() === sipa.toLowerCase())
}

/** Slots a day the pasted-address search tries past the last known one. It is offline. */
export const OWN_SEARCH_LOOKAHEAD = 100

/**
 * This account's own address `sipa`, searched offline from chain day `toDay` back to `fromDay`,
 * past the slots in `records` and its `SIPA` event `salts`.
 */
export async function findOwnSlot(
  keys: ResolverPaymentKeys,
  deployment: SipaDeployment,
  sipa: Address,
  records: readonly SipaDeposit[],
  salts: ReadonlySet<string>,
  fromDay: number,
  toDay: number,
): Promise<ResolverCandidate | undefined> {
  // A day a call: the window then holds one day's derivations.
  const slots = { ...SELF_SLOTS, lookahead: OWN_SEARCH_LOOKAHEAD }
  for (let day = toDay; day >= fromDay; day--) {
    const found = await findSlot(slots, keys, [deployment], sipa, records, salts, day, day)
    if (found) return found
  }
  return undefined
}

/** What a record of the account's addresses is stamped with. */
export interface ResolverRecordContext {
  recipient: AztecAddress
  l1ChainId: number
  networkId: string
  now: number
}

/** The record `candidate` opens before its funds are read: in its deployment's credited token. */
export function resolverCandidateFields(
  candidate: ResolverCandidate,
  context: ResolverRecordContext,
): SipaDepositFields {
  const token = candidate.deployment.tokens[0] ?? NATIVE_ETH
  return {
    sipaAddress: candidate.sipaAddress,
    phase: "resolved",
    recipientL2Address: context.recipient.toString(),
    messageSecret: candidate.messageSecret,
    recipientHash: candidate.recipientHash,
    recoveryAddress: "",
    origin: candidate.origin,
    l1ChainId: context.l1ChainId,
    networkId: context.networkId,
    amountAtomic: "0",
    tokenAddress: token.address,
    tokenSymbol: token.symbol,
    tokenDecimals: token.decimals,
    startTime: context.now,
  }
}

/**
 * Candidates one pass of a resolver address search derives, over every deployment, day and resolver
 * key: about a minute of derivation on a laptop. A deployment's days run to the chain head, so a
 * pass covers fewer nonces of each day as they grow.
 */
export const RESOLVER_SEARCH_PASS = 18_432

/** One deployment's share of a resolver address search. */
export interface ResolverSearchSpan<R> {
  /** Chain days times resolver keys: the candidates each daily nonce adds. */
  slots: number
  /** The record of the address among nonces `from` to `to - 1` of each day and key, else null. */
  search(nonces: { from: number; to: number }): Promise<R | null>
}

/**
 * One pass of a search for an address among every nonce a resolver may hand out in a day, up to
 * `MAX_NONCE`. It searches the daily nonces from `from` that fit `RESOLVER_SEARCH_PASS`
 * candidates, and at least one. It returns the record, else where the next pass starts, else null
 * once no nonce is left or no deployment has a resolver key. A deployment whose search fails still
 * lets the others find the address, and its failure is thrown only when none does.
 */
export async function searchResolverNonces<R>(
  spans: readonly ResolverSearchSpan<R>[],
  from: number,
): Promise<{ record: R } | { next: number } | null> {
  const slots = spans.reduce((sum, span) => sum + span.slots, 0)
  if (!slots) return null
  const to = Math.min(MAX_NONCE, from + Math.max(1, Math.floor(RESOLVER_SEARCH_PASS / slots)))
  let failure: { error: unknown } | undefined
  for (const span of spans) {
    if (!span.slots) continue
    const record = await span.search({ from, to }).catch((error: unknown) => {
      failure ??= { error }
      return null
    })
    if (record) return { record }
  }
  if (failure) throw failure.error
  return to < MAX_NONCE ? { next: to } : null
}

/**
 * `deployment`'s share of a search for the resolver address `sipa`, over chain days `fromDay` to
 * `toDay`. Its one resolver key hands out one address a day at each nonce.
 */
export function resolverSearchSpan(
  keys: ResolverPaymentKeys,
  deployment: ResolverDeployment,
  sipa: Address,
  fromDay: number,
  toDay: number,
): ResolverSearchSpan<ResolverCandidate> {
  const target = sipa.toLowerCase()
  return {
    slots: Math.max(0, toDay - fromDay + 1),
    async search({ from, to }) {
      for (let nonce = from; nonce < to; nonce++) {
        for (let day = toDay; day >= fromDay; day--) {
          const salt = RESOLVER_SLOTS.salt(deployment, keys, day, nonce)
          const candidate = await deriveCandidate(
            deployment,
            keys,
            day,
            nonce,
            salt,
            RESOLVER_SLOTS.resweepable,
          )
          if (candidate.sipaAddress.toLowerCase() === target) return candidate
        }
      }
      return null
    },
  }
}

/**
 * The record a resolver payment opens: the address holds one of its deployment's tokens, else ETH.
 * Undefined while it holds nothing.
 */
export function resolverPaymentFields(
  candidate: ResolverCandidate,
  balances: ReadonlyMap<string, bigint>,
  context: ResolverRecordContext,
): SipaDepositFields | undefined {
  const held = holding(candidate, balances)
  if (!held) return undefined
  const { token, balance } = held
  return {
    ...resolverCandidateFields(candidate, context),
    phase: "sweeping",
    amountAtomic: balance.toString(),
    tokenAddress: token.address,
    tokenSymbol: token.symbol,
    tokenDecimals: token.decimals,
    fundingTokenSymbol: token.symbol,
  }
}

/**
 * The first of the deployment's tokens the address holds, else its ETH. A route that sweeps ETH lists
 * it by its marker, but `balances` keys ETH by the zero address alone.
 */
function holding(
  candidate: ResolverCandidate,
  balances: ReadonlyMap<string, bigint>,
): { token: SipaFundingToken; balance: bigint } | undefined {
  for (const token of [...candidate.deployment.tokens, NATIVE_ETH]) {
    const key = isNativeEth(token.address) ? NATIVE_ETH.address : token.address.toLowerCase()
    const balance = balances.get(key) ?? 0n
    if (balance > 0n) return { token, balance }
  }
  return undefined
}

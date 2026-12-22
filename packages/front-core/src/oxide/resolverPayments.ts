/**
 * Resolver payments, found and published by the wallet.
 *
 * A sender who pays a tag through the ENS resolver funds an address the resolver derived for one
 * `(day, nonce)`: a salt hashed from the account's resolver shared secret, which the wallet sealed to the
 * resolver's operator, where `day` is the L1 block's UTC day and the nonce counts up from 0 per
 * account and day, one per resolve. The wallet derives the shared secret from its master secret, so it
 * derives the same addresses. The scan reads the ones the resolver could have handed out, records a
 * funded one as an incoming deposit and owes its broadcast: the resolver does not publish the
 * addresses it hands out.
 *
 * The record carries the salt and the full origin, so the pipeline claims and publishes it like any
 * other, and the event its broadcast sends is pinned to it by salt rather than recorded again.
 */

import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  deriveSharedSecretSalt,
  deriveSharedSecretCommitment,
} from "@obsidion/l1-contracts/resolver_shared_secret.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import type { Address, Hex, PublicClient } from "viem"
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
} from "@obsidion/sdk"
import { sipaFactoryFor, sipaGenerations } from "@obsidion/core/oxide"
import { logger } from "../utils/logger"

import { computeSIPAAddress } from "@obsidion/l1-contracts/sipa_address.js"
import { computeIntentSIPAAddress } from "@obsidion/l1-contracts/intent_sipa_address.js"
import type { SipaDeposit, SipaDepositFields } from "../engine/deposits/sipaDeposits"
import { NATIVE_ETH, type SipaFundingToken } from "./sipaFunding"

/**
 * Unused nonces watched past the highest one in use. Every resolve takes a nonce, paid or not (a
 * sender's wallet can resolve the name several times before it sends), so the window has to reach
 * past a few unpaid ones.
 */
export const RESOLVER_NONCE_LOOKAHEAD = 15

/** Nonces per day the window ever reaches; bounds derivation and the call size. */
export const RESOLVER_MAX_NONCES_PER_DAY = 60

/** Chain days the window reads, today included. A payment older than that has no record. */
export const RESOLVER_LOOKBACK_DAYS = 24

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
  /** The operator the account's record names, whose resolver shared secret salts the addresses. */
  resolverOperator: Address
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

/**
 * The deployments whose resolver can hand out addresses for `recoveryAccount`: per metadata
 * registry, the account's user record names one operator, and that operator's forwarding table names
 * the profile deployment its addresses route through. A record bound to another shared secret or L2 account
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
  /** The account's resolver shared secret for an operator. */
  resolverSharedSecret: ResolverPaymentKeys["resolverSharedSecret"]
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
    const commitment = await deriveSharedSecretCommitment(
      deps.resolverSharedSecret(resolution.operator.owner),
      deps.recoveryAccount,
    )
    if (
      !commitment.equals(Fr.fromHexString(resolution.sharedSecretCommitment)) ||
      resolution.l2Address.toLowerCase() !== deps.recipient.toString().toLowerCase()
    ) {
      logger.warn(
        `[resolverPayments] the user record in ${registry} is bound to another shared secret`,
      )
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
          resolverOperator: resolution.operator.owner,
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
  /** The account's resolver shared secret for an operator (`deriveResolverSharedSecret`). */
  resolverSharedSecret(operator: Address): Fr
  /** The wallet-only key its own addresses' salts hash from (`deriveSelfSipaKey`). */
  selfSipaKey: Fr
  recipient: AztecAddress
}

/**
 * How a window numbers a day's addresses and salts them, the `resweepable` flag their CREATE2
 * commits to, and how far past the last used slot it looks.
 */
export interface SipaSlots<D extends SipaDeployment> {
  salt(deployment: D, keys: ResolverPaymentKeys, day: number, nonce: number): Fr | Promise<Fr>
  nonce(slot: number): number
  resweepable: boolean
  lookahead: number
  /** Slots a day ever reaches; bounds derivation and the call size. */
  perDay: number
}

/**
 * The resolver's: a salt from the account's resolver shared secret for the deployment's operator, nonces
 * counting up from 0. The operator's gateway derives the same salt from the shared secret it opened.
 */
export const RESOLVER_SLOTS: SipaSlots<ResolverDeployment> = {
  salt: (d, keys, day, nonce) =>
    deriveSharedSecretSalt(
      keys.resolverSharedSecret(d.resolverOperator),
      d.recoveryAccount,
      day,
      nonce,
    ),
  nonce: (slot) => slot,
  resweepable: RESOLVER_RESWEEPABLE,
  lookahead: RESOLVER_NONCE_LOOKAHEAD,
  perDay: RESOLVER_MAX_NONCES_PER_DAY,
}

/**
 * The wallet's own (`SipaSelfResolver`): a salt from the self-SIPA key, nonces counting down. A new
 * address is refused while `lookahead` are unpublished, so every one shown stays in the window.
 */
export const SELF_SLOTS: SipaSlots<SipaDeployment> = {
  salt: (_, keys, day, nonce) => deriveSelfSipaSecret(keys.selfSipaKey, day, nonce),
  nonce: (slot) => selfSipaNonce(slot),
  // `SELF_BROADCAST_RESWEEPABLE`, which a test pins: the hand-out's address commits to it.
  resweepable: true,
  lookahead: 3,
  // The cap keeps the window within 3 of the last used slot, so a busy day needs no ceiling.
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
            const salt = await slots.salt(deployment, keys, day, nonce)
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

/** This account's own address `sipa`, searched as {@link findSlot} searches. */
export function findOwnSlot(
  keys: ResolverPaymentKeys,
  deployment: SipaDeployment,
  sipa: Address,
  records: readonly SipaDeposit[],
  salts: ReadonlySet<string>,
  fromDay: number,
  toDay: number,
): Promise<ResolverCandidate | undefined> {
  return findSlot(SELF_SLOTS, keys, [deployment], sipa, records, salts, fromDay, toDay)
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

/** The first of the deployment's tokens the address holds, else its ETH. */
function holding(
  candidate: ResolverCandidate,
  balances: ReadonlyMap<string, bigint>,
): { token: SipaFundingToken; balance: bigint } | undefined {
  for (const token of [...candidate.deployment.tokens, NATIVE_ETH]) {
    const balance = balances.get(token.address.toLowerCase()) ?? 0n
    if (balance > 0n) return { token, balance }
  }
  return undefined
}

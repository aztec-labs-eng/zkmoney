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

export const RESOLVER_MAX_NONCES_PER_DAY = 60

export const RESOLVER_LOOKBACK_DAYS = 24

export const RESOLVER_READS_PER_PASS = RESOLVER_LOOKBACK_DAYS * RESOLVER_MAX_NONCES_PER_DAY

const RESOLVER_RESWEEPABLE = true

const DAY_MS = 86_400_000

export interface SipaDeployment {
  portal: Address
  sipaFactory: Address
  protocol: "account" | "factory"
  forwardingTable: Address
  implementation: Address
  rollupVersion: bigint
  recoveryAccount: Address
  accountFactory: Address
  tokens: readonly SipaFundingToken[]
}

export interface ResolverDeployment extends SipaDeployment {
  resolverPublicKey: SipaK1Point
}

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

export interface ResolverDeploymentSource {
  tuple: OxideEnvTuple
  tokens: readonly [SipaFundingToken, ...SipaFundingToken[]]
}

const sameKey = (a: SipaK1Point, b: SipaK1Point) => a.x === b.x && a.y === b.y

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

export interface ResolverPaymentKeys {
  stealthScalar: bigint
  selfSipaKey: Fr
  recipient: AztecAddress
}

export interface SipaSlots<D extends SipaDeployment> {
  salt(deployment: D, keys: ResolverPaymentKeys, day: number, nonce: number): Fr
  nonce(slot: number): number
  resweepable: boolean
  lookahead: number
  perDay: number
}

export const RESOLVER_SLOTS: SipaSlots<ResolverDeployment> = {
  salt: (d, keys, day, nonce) =>
    deriveSharedSecret(d.resolverPublicKey, keys.stealthScalar, day, nonce),
  nonce: (slot) => slot,
  resweepable: RESOLVER_RESWEEPABLE,
  lookahead: RESOLVER_MAX_NONCES_PER_DAY,
  perDay: RESOLVER_MAX_NONCES_PER_DAY,
}

export const SELF_SLOTS: SipaSlots<SipaDeployment> = {
  salt: (_, keys, day, nonce) => deriveSelfSipaSecret(keys.selfSipaKey, day, nonce),
  nonce: (slot) => selfSipaNonce(slot),
  resweepable: true,
  lookahead: 3,
  perDay: Infinity,
}

export interface ResolverCandidate {
  deployment: SipaDeployment
  day: number
  nonce: number
  sipaAddress: Address
  messageSecret: string
  recipientHash: string
  origin: NonNullable<SipaDeposit["origin"]>
}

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

export interface ResolverRecordContext {
  recipient: AztecAddress
  l1ChainId: number
  networkId: string
  now: number
}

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

export const RESOLVER_SEARCH_PASS = 18_432

export interface ResolverSearchSpan<R> {
  slots: number
  search(nonces: { from: number; to: number }): Promise<R | null>
}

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

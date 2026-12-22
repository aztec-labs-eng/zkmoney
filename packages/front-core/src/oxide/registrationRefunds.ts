import {
  decodeEventLog,
  erc20Abi,
  type Address,
  type Hash,
  type PublicClient,
  type TransactionReceipt,
} from "viem"
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL, registrationFloor } from "@obsidion/core/constants"
import { WalletError, bestEffort } from "../engine/errors"
import { loadRecords } from "../engine/store/persistentStore"
import type {
  PendingRegistrationRecord,
  RegistrationTerms,
} from "../engine/registration/registrationRecord"
import {
  latestRegistration,
  registrationAt,
  type RegistrationStore,
} from "../engine/registration/registrations"
import {
  selectSipaDeposit,
  type SipaDeposit,
  type SipaDeposits,
} from "../engine/deposits/sipaDeposits"
import { sweepsInto } from "./depositTokenRoutes"
import { inRowUnits, readSipaBalance, readSipaHolding, type SipaFundingToken } from "./sipaFunding"

export function registrationNeedsRefund(
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  reached: boolean,
  seen: bigint,
  sweepFee?: bigint,
): boolean {
  if (
    !reached ||
    record.sweptAt !== undefined ||
    record.sweepTxHash ||
    (record.phase !== "awaiting_deposit" && record.phase !== "funded")
  )
    return false
  const { fee } = record
  if (sweepFee !== undefined && BigInt(fee) < sweepFee) return true
  if (
    terms?.fee === fee &&
    terms.minDeposit !== undefined &&
    (record.fundedAt !== undefined ||
      record.phase === "funded" ||
      seen >= registrationFloor({ min: BigInt(terms.minDeposit), fee: BigInt(fee) }))
  )
    return false
  if (terms?.fee !== undefined && terms.fee !== fee) return true
  return terms?.earnedExpected === true && terms.fee !== undefined && terms.feeWaived !== true
}

export interface RegistrationReachEvidence {
  depositAdmitted: boolean
  refunded: boolean
  reached?: boolean
  seen: bigint
}

export function registrationRecoveryNeeded(
  record: PendingRegistrationRecord | null,
  terms: RegistrationTerms | null,
  evidence: RegistrationReachEvidence,
  sweepFee?: bigint,
): boolean {
  if (record === null) return false
  if (!evidence.depositAdmitted && terms?.earnedExpected !== true) return false
  const reached = evidence.depositAdmitted || evidence.refunded || evidence.reached === true
  return registrationNeedsRefund(record, terms, reached, evidence.seen, sweepFee)
}

export interface RegistrationRefund {
  amount: bigint
  txHash: Hash
}

export interface RegistrationRecoveryDeps {
  registrations: Pick<RegistrationStore, "view" | "apply">
  sipaDeposits: Pick<SipaDeposits, "view" | "get" | "apply">
  l1(): PublicClient
  fundingTokens(fee: SipaFundingToken): Promise<[SipaFundingToken, ...SipaFundingToken[]]>
  decimalsOf(token: Address): Promise<number>
  admissionFloor(record: PendingRegistrationRecord): bigint
  entryFor(
    record: PendingRegistrationRecord,
    refund: RegistrationRefund,
  ): PendingRegistrationRecord["refundedEntry"]
  heal(networkId: string): Promise<unknown>
}

type Recovery = RegistrationRecoveryDeps & { reconciling: Map<string, Promise<void>> }

export function createRegistrationRecovery(deps: RegistrationRecoveryDeps) {
  const c: Recovery = { ...deps, reconciling: new Map() }
  return {
    refunded: (record: PendingRegistrationRecord) => registrationRefunded(c, record),
    confirmed: (
      sipa: string,
      token: string,
      txHash: Hash,
      readReceipt: (hash: Hash) => Promise<TransactionReceipt>,
    ) => registrationRefundConfirmed(c, sipa, token, txHash, readReceipt),
    reconcile: (record: PendingRegistrationRecord) => reconcileRegistrationRefund(c, record),
    reopen: (record: PendingRegistrationRecord) => reopenRefundedDeposit(c, record),
    assertUnfunded: (record: PendingRegistrationRecord) => assertRegistrationUnfunded(c, record),
    prepare: (record: PendingRegistrationRecord, networkId: string) =>
      prepareRegistrationRefund(c, record, networkId),
    assertRefunded: (record: PendingRegistrationRecord) => assertRegistrationRefunded(c, record),
  }
}

export type RegistrationRecovery = ReturnType<typeof createRegistrationRecovery>

function loadedRegistrations(c: Recovery): readonly PendingRegistrationRecord[] {
  const { records, loaded, failed } = c.registrations.view.get()
  if (!loaded && !failed) throw new WalletError("wallet.notReady", "registrations not loaded")
  return records
}

function knownRegistrations(c: Recovery): readonly PendingRegistrationRecord[] {
  if (c.registrations.view.get().failed)
    throw new WalletError("wallet.notReady", "registrations could not be read")
  return loadedRegistrations(c)
}

function assertCurrent(c: Recovery, record: PendingRegistrationRecord): void {
  const current = latestRegistration(knownRegistrations(c), record.account)
  if (
    !current ||
    current.sipaAddress !== record.sipaAddress ||
    current.nameHash !== record.nameHash ||
    current.l2Address !== record.l2Address ||
    current.fee !== record.fee ||
    current.depositToken !== record.depositToken ||
    current.sweptAt !== undefined ||
    current.sweepTxHash ||
    (current.phase !== "awaiting_deposit" && current.phase !== "funded")
  ) {
    throw new WalletError("refund.registrationChanged")
  }
}

function depositMatches(record: PendingRegistrationRecord, deposit: SipaDeposit): boolean {
  return deposit.recipientL2Address?.toLowerCase() === record.l2Address.toLowerCase()
}

function acceptedToken(record: PendingRegistrationRecord, token: string | undefined): boolean {
  return token !== undefined && sweepsInto(record.l1ChainId, token, record.depositToken)
}

async function refundedAmount(
  c: Recovery,
  receipt: TransactionReceipt,
  record: PendingRegistrationRecord,
): Promise<bigint> {
  let refunded = 0n
  if (receipt.status !== "success") return refunded
  const fee = registrationToken(record)
  for (const log of receipt.logs) {
    if (!acceptedToken(record, log.address)) continue
    let value: bigint
    try {
      const event = decodeEventLog({
        abi: erc20Abi,
        eventName: "Transfer",
        data: log.data,
        topics: log.topics,
      })
      if (event.args.from.toLowerCase() !== record.sipaAddress.toLowerCase()) continue
      value = event.args.value
    } catch {
      continue
    }
    const sent = sameToken(fee, log.address)
      ? fee
      : { ...fee, address: log.address, decimals: await c.decimalsOf(log.address) }
    refunded += inRowUnits(value, sent, fee)
  }
  return refunded
}

function registrationToken(record: PendingRegistrationRecord): SipaFundingToken {
  return {
    address: record.depositToken as Address,
    symbol: WALLET_TOKEN_SYMBOL,
    decimals: DEFAULT_DECIMALS,
  }
}

const sameToken = (token: SipaFundingToken, address: string) =>
  token.address.toLowerCase() === address.toLowerCase()

const refundsOf = (c: Recovery, record: PendingRegistrationRecord) =>
  registrationAt(loadedRegistrations(c), record.sipaAddress)?.refunds

function refundEvidence(c: Recovery, record: PendingRegistrationRecord): Hash[] {
  return refundsOf(c, record)?.txHashes ?? []
}

function unsizedRefunds(c: Recovery, record: PendingRegistrationRecord): Hash[] {
  const known = refundsOf(c, record)
  return known?.txHashes.filter((hash) => !(hash in (known.amounts ?? {}))) ?? []
}

function sizedRefunds(c: Recovery, record: PendingRegistrationRecord): Record<string, bigint> {
  return Object.fromEntries(
    Object.entries(refundsOf(c, record)?.amounts ?? {}).map(([hash, amount]) => [
      hash,
      BigInt(amount),
    ]),
  )
}

async function rememberRefund(
  c: Recovery,
  record: PendingRegistrationRecord,
  txHash: Hash,
  amount?: bigint,
): Promise<void> {
  const known = refundsOf(c, record)
  const isNew = !known?.txHashes.includes(txHash)
  const sizes = amount !== undefined && !(txHash in (known?.amounts ?? {}))
  if (!isNew && !sizes) return
  await c.registrations.apply(record.sipaAddress, {
    type: "refunded",
    txHash,
    ...(amount !== undefined ? { amount: amount.toString() } : {}),
  })
}

async function settleRefundedRegistration(
  c: Recovery,
  record: PendingRegistrationRecord,
  txHash: Hash,
  amount: bigint,
): Promise<void> {
  const live = latestRegistration(knownRegistrations(c), record.account)
  if (
    live?.sipaAddress.toLowerCase() !== record.sipaAddress.toLowerCase() ||
    live.sweptAt !== undefined ||
    live.sweepTxHash
  )
    return
  const funded = live.fundedAt !== undefined || live.phase === "funded"
  const pooled = funded
    ? Object.entries(sizedRefunds(c, record)).reduce(
        (sum, [hash, prior]) => (hash === txHash ? sum : sum + prior),
        amount,
      )
    : amount
  const entry = c.entryFor(live, { amount: pooled, txHash })
  if (!entry) return
  await c.registrations.apply(record.sipaAddress, {
    type: "refunded",
    txHash,
    amount: amount.toString(),
    entry,
  })
}

function assertDeposit(
  record: PendingRegistrationRecord,
  deposit: SipaDeposit | null,
): asserts deposit is SipaDeposit {
  if (!deposit || !depositMatches(record, deposit)) {
    throw new WalletError("refund.depositUnavailable")
  }
}

const depositOf = (c: Recovery, sipa: string): SipaDeposit | null =>
  selectSipaDeposit(c.sipaDeposits.view.get(), sipa) ?? null

function railRecord(c: Recovery, record: PendingRegistrationRecord): SipaDeposit | null {
  const deposit = depositOf(c, record.sipaAddress)
  return deposit !== null &&
    depositMatches(record, deposit) &&
    acceptedToken(record, deposit.tokenAddress)
    ? deposit
    : null
}

function registrationRefunded(c: Recovery, record: PendingRegistrationRecord): boolean {
  const deposit = railRecord(c, record)
  if (deposit?.phase === "recoverable" || deposit?.phase === "sweeping") return false
  if (deposit?.phase === "recovered" && deposit.recoveryTxHash) return true
  return refundEvidence(c, record).length > 0
}

async function registrationRefundConfirmed(
  c: Recovery,
  sipa: string,
  token: string,
  txHash: Hash,
  readReceipt: (hash: Hash) => Promise<TransactionReceipt>,
): Promise<void> {
  const record = registrationAt(knownRegistrations(c), sipa)
  if (!record || !acceptedToken(record, token)) return
  await rememberRefund(c, record, txHash)
  const receipt = await bestEffort("refund.unchecked", readReceipt(txHash))
  if (!receipt) return
  const amount = await refundedAmount(c, receipt, record)
  if (amount > 0n) await settleRefundedRegistration(c, record, txHash, amount)
  await rememberRefund(c, record, txHash, amount)
}

function reconcileRegistrationRefund(
  c: Recovery,
  record: PendingRegistrationRecord,
): Promise<void> {
  const store = c.sipaDeposits
  const deposit = depositOf(c, record.sipaAddress)
  if (!deposit || !depositMatches(record, deposit)) return Promise.resolve()
  const hash = deposit.recoveryTxHash
  const settled = deposit.phase === "recovered"
  const named = acceptedToken(record, deposit.tokenAddress)
  const remembered = hash !== undefined && refundEvidence(c, record).includes(hash)
  if (settled && named && hash !== undefined && !remembered)
    return rememberRefund(c, record, hash).then(() => reconcileRegistrationRefund(c, record))
  const unsized = unsizedRefunds(c, record)
  const unread = hash !== undefined && !remembered && !(settled && named)
  const unsettled = hash !== undefined && !settled && named && recovering(deposit)
  if (!unread && !unsettled && unsized.length === 0) return Promise.resolve()
  const key = `${deposit.sipaAddress.toLowerCase()}:${hash ?? ""}`
  let inflight = c.reconciling.get(key)
  if (!inflight) {
    const client = c.l1()
    inflight = (async () => {
      for (const owed of unsized) {
        const receipt = await bestEffort(
          "refund.unchecked",
          client.getTransactionReceipt({ hash: owed }),
        )
        if (!receipt) continue
        const amount = await refundedAmount(c, receipt, record)
        if (amount > 0n) await settleRefundedRegistration(c, record, owed, amount)
        await rememberRefund(c, record, owed, amount)
      }
      if (unread && hash !== undefined) {
        const receipt = await client.getTransactionReceipt({ hash })
        if (receipt.status !== "success") {
          await store.apply(deposit.sipaAddress, { type: "recoveryReverted", txHash: hash })
          return
        }
        const amount = await refundedAmount(c, receipt, record)
        if (amount > 0n) {
          await settleRefundedRegistration(c, record, hash, amount)
          await rememberRefund(c, record, hash, amount)
        }
      }
      if (!unsettled || hash === undefined) return
      const balance = await readSipaBalance(
        client,
        record.sipaAddress as Address,
        await c.fundingTokens(registrationToken(record)),
      )
      const latest = await store.get(deposit.sipaAddress)
      if (balance === 0n && latest && recovering(latest) && latest.recoveryTxHash === hash)
        await store.apply(deposit.sipaAddress, {
          type: "recoverySent",
          txHash: hash,
          confirmed: true,
        })
    })().finally(() => c.reconciling.delete(key))
    c.reconciling.set(key, inflight)
  }
  return inflight
}

function recovering(deposit: SipaDeposit): boolean {
  return !deposit.sweepTxHash && deposit.phase !== "pendingClaim" && deposit.phase !== "claimed"
}

async function reopenRefundedDeposit(c: Recovery, record: PendingRegistrationRecord) {
  await c.sipaDeposits.apply(record.sipaAddress, { type: "reentered" })
}

async function assertRegistrationUnfunded(
  c: Recovery,
  record: PendingRegistrationRecord,
): Promise<void> {
  assertCurrent(c, record)
  if (record.phase !== "awaiting_deposit" || record.fundedAt !== undefined)
    throw new WalletError("refund.depositReached")
  const balance = await readSipaBalance(
    c.l1(),
    record.sipaAddress as Address,
    await c.fundingTokens(registrationToken(record)),
  )
  if (balance !== 0n) throw new WalletError("refund.depositReached")
  assertCurrent(c, record)
}

async function prepareRegistrationRefund(
  c: Recovery,
  record: PendingRegistrationRecord,
  networkId: string,
): Promise<SipaDeposit> {
  assertCurrent(c, record)
  await c.heal(networkId)
  const deposit = (await c.sipaDeposits.get(record.sipaAddress)) ?? null
  assertDeposit(record, deposit)
  const { token, status } = await readSipaHolding(
    c.l1(),
    record.sipaAddress as Address,
    await c.fundingTokens(registrationToken(record)),
  )
  if (status.balance === 0n) throw new WalletError("refund.nothingHeld")
  assertCurrent(c, record)
  return {
    ...deposit,
    amountAtomic: status.balance.toString(),
    tokenAddress: token.address,
    tokenSymbol: token.symbol,
    tokenDecimals: token.decimals,
  }
}

async function assertRegistrationRefunded(
  c: Recovery,
  record: PendingRegistrationRecord,
): Promise<RegistrationRefund> {
  assertCurrent(c, record)
  await loadRecords(c.sipaDeposits.view)
  await bestEffort("refund.unchecked", reconcileRegistrationRefund(c, record))
  const refunded = registrationRefunded(c, record)
  const shown = railRecord(c, record)
  if (refunded && shown?.phase === "recovered" && shown.recoveryTxHash)
    await rememberRefund(c, record, shown.recoveryTxHash)
  const hashes = refunded ? refundEvidence(c, record) : []
  if (hashes.length === 0) {
    assertDeposit(record, depositOf(c, record.sipaAddress))
    throw new WalletError("refund.notRecovered")
  }
  const client = c.l1()
  const [receipts, balance] = await Promise.all([
    Promise.allSettled(hashes.map((hash) => client.getTransactionReceipt({ hash }))),
    readSipaBalance(
      client,
      record.sipaAddress as Address,
      await c.fundingTokens(registrationToken(record)),
    ),
  ])
  const sizes = await Promise.all(
    receipts.map((receipt) =>
      receipt.status === "fulfilled" ? refundedAmount(c, receipt.value, record) : undefined,
    ),
  )
  let largest: RegistrationRefund | undefined
  let unread = false
  sizes.forEach((amount, i) => {
    if (amount === undefined) {
      unread = true
      return
    }
    if (amount > 0n && (largest === undefined || amount >= largest.amount))
      largest = { amount, txHash: hashes[i] }
  })
  const pooled = latestRegistration(knownRegistrations(c), record.account)?.refundedEntry
  const sizeOf = (hash: string) => sizes[hashes.indexOf(hash as Hash)] ?? 0n
  const counted = Object.keys(sizedRefunds(c, record))
  if (pooled && sizeOf(pooled.recoveryTxHash) > 0n && counted.every((hash) => sizeOf(hash) > 0n)) {
    const returned = counted.reduce((sum, hash) => sum + sizeOf(hash), 0n)
    const amount = returned < BigInt(pooled.amount) ? returned : BigInt(pooled.amount)
    if (amount > (largest?.amount ?? 0n))
      largest = { amount, txHash: pooled.recoveryTxHash as Hash }
  }
  if (balance !== 0n || (largest === undefined && !unread))
    throw new WalletError("refund.incomplete")
  if (largest === undefined || (unread && largest.amount < c.admissionFloor(record)))
    throw new WalletError("refund.receiptUnread")
  assertCurrent(c, record)
  return largest
}

import { WalletError } from "@obsidion/core/errors"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { erc20Abi, TransactionReceiptNotFoundError, type Address, type PublicClient } from "viem"
import {
  currentRegistration,
  derived,
  isNativeEth,
  isRegistrationEscalated,
  L1_RECEIPT_POLL_MS,
  loadRecords,
  registrationPayment,
  selectPendingEntry,
  selectSipaDeposit,
  submissionGone,
  task,
  valueOf,
  within,
  type AnchoredKey,
  type IdentityView,
  type PendingRegistrationRecord,
  type QueryEntry,
  type ReadonlyStore,
  type RegistrationRecovery,
  type RegistrationStore,
  type Service,
  type Session,
  type SipaDeposit,
  type SipaDeposits,
  type SubmittedTx,
  type Task,
  type TransferScanDeps,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import {
  depositAdmitted,
  depositShown,
  expectsEarned,
  hasCustody,
  type AdmissionRules,
} from "../../registration/admission"
import {
  signedSchedule,
  signedWithoutSchedule,
  termsUnpriced,
} from "../../registration/registrationAsk"
import { readRegistrationStage, type StageReads } from "./registrationStage"

type Fr = AnchoredKey["msk"]
type Hex = `0x${string}`

const FAST_MS = 5_000
const SLOW_MS = 45_000

export function detectionCadence(
  record: PendingRegistrationRecord | null,
  nextMs: number,
  now: number,
): number {
  const fast = record !== null && hasCustody(record) && !isRegistrationEscalated(record, now)
  return Math.max(fast ? FAST_MS : SLOW_MS, nextMs)
}

export function registrationDetection<D>(
  registrations: Pick<RegistrationStore, "view">,
  reads: () => Service<D>,
  now: () => number,
  tick: (deps: D) => Promise<{ nextMs: number }>,
): Task {
  return task("registrationDetection", {
    needs: {},
    every: SLOW_MS,
    whenHidden: "pause",
    backoff: { baseMs: 30_000, maxMs: 300_000 },
    async run({ signal }) {
      const records = await within(loadRecords(registrations.view), "registrations", {
        signal,
      })
      if (!currentRegistration(records)) return
      const deps = await reads().ready(signal)
      const ticked = tick(deps)
      const { nextMs } = await within(ticked, "registrationDetection", { signal })
      const open = currentRegistration(registrations.view.get().records)
      return { nextMs: detectionCadence(open, nextMs, now()) }
    },
  })
}

const SEEDING = { every: "once", backoff: { baseMs: 60_000, maxMs: 3_600_000 } } as const

type SeedingDeps<P = Session["page"]> = {
  sipaDeposits: Pick<SipaDeposits, "view" | "apply">
  registrations: Pick<RegistrationStore, "view">
  identity: ReadonlyStore<IdentityView>
  auth: { getSecretKey(): Promise<Fr | undefined> }
  page: P
}

async function unlocked<P>(own: SeedingDeps<P>, signal: AbortSignal) {
  const identity = own.identity.get().value
  const secret = await within(own.auth.getSecretKey(), "secret", { signal })
  if (!identity?.handle || !secret) throw new WalletError("wallet.notReady", "no name or secret")
  return { handle: identity.handle, address: identity.address as Hex, secret }
}

export function registrationRederive<P>(
  needs: Pick<TransferScanDeps, "wallet">,
  own: SeedingDeps<P>,
  seed: (
    page: P,
    networkId: string,
    secret: Fr,
    handle: string,
    l2Address: Hex,
    deposits: Pick<SipaDeposits, "apply">,
  ) => Promise<unknown>,
): Task {
  return task("registrationRederive", {
    ...SEEDING,
    needs,
    after: { firstBalance: true, depositsReplayed: true, movesReplayed: true },
    async run({ wallet, signal }) {
      const { handle, address, secret } = await unlocked(own, signal)
      const seeded = seed(own.page, wallet.networkId, secret, handle, address, own.sipaDeposits)
      await within(seeded, "registrationRederive", { signal })
    },
  })
}

export function registrationHeal<P>(
  needs: Pick<TransferScanDeps, "wallet">,
  own: SeedingDeps<P>,
  heal: (own: SeedingDeps<P>, page: P, networkId: string) => Promise<unknown>,
): Task {
  return task("registrationHeal", {
    ...SEEDING,
    needs,
    after: { firstBalance: true },
    async run({ wallet, signal }) {
      await unlocked(own, signal)
      const healed = heal(own, own.page, wallet.networkId)
      await within(healed, "registrationHeal", { signal })
    },
  })
}

export function registrationRefunds(own: {
  registrations: Pick<RegistrationStore, "view">
  sipaDeposits: Pick<SipaDeposits, "view">
  recovery: Pick<RegistrationRecovery, "reconcile">
}): Task {
  return task("registrationRefunds", {
    needs: {},
    every: 15_000,
    whenHidden: "pause",
    backoff: { baseMs: 15_000, maxMs: 300_000 },
    async run({ signal }) {
      const reconciled = Promise.all([
        loadRecords(own.registrations.view),
        loadRecords(own.sipaDeposits.view),
      ]).then(([records]) => Promise.all(records.map((r) => own.recovery.reconcile(r))))
      await within(reconciled, "registrationRefunds", { signal })
    },
  })
}

const savedFunding = (record: PendingRegistrationRecord) =>
  registrationPayment(record.sipaAddress, record, { status: "none" }) === "check"

type SavedFundingClient = Pick<
  PublicClient,
  "getTransaction" | "getTransactionCount" | "getTransactionReceipt" | "getBalance" | "readContract"
>

const heldOnL1 = (client: SavedFundingClient, record: PendingRegistrationRecord) => {
  const address = record.sipaAddress as Address
  if (isNativeEth(record.depositToken)) return client.getBalance({ address })
  return client.readContract({
    address: record.depositToken as Address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
  })
}

export function registrationSavedFunding(own: {
  registrations: Pick<RegistrationStore, "view" | "apply">
  sipaDeposits: Pick<SipaDeposits, "view">
  l1Client(): SavedFundingClient
  now(): number
}): Task {
  const { registrations } = own
  const settle = async (record: PendingRegistrationRecord, tx: SubmittedTx) => {
    const client = own.l1Client()
    const learned = (known: SubmittedTx) =>
      registrations.apply(record.sipaAddress, { type: "fundingSubmitted", tx: known })
    const failed = { type: "submissionFailed", txHash: tx.txHash } as const
    const landedOnceSeen = async () => {
      const deposit = selectSipaDeposit(own.sipaDeposits.view.get(), record.sipaAddress)
      if (BigInt(deposit?.heldBalance ?? 0) > 0n)
        await registrations.apply(record.sipaAddress, { type: "fundingLanded", txHash: tx.txHash })
    }
    if (await submissionGone(client, tx, learned, own.now())) {
      if ((await heldOnL1(client, record)) > 0n) return void (await landedOnceSeen())
      return void (await registrations.apply(record.sipaAddress, failed))
    }
    const receipt = await client.getTransactionReceipt({ hash: tx.txHash }).catch((e: unknown) => {
      if (e instanceof TransactionReceiptNotFoundError) return undefined
      throw e
    })
    if (!receipt) return
    if (receipt.status !== "success")
      return void (await registrations.apply(record.sipaAddress, failed))
    await landedOnceSeen()
  }
  return task("registrationSavedFunding", {
    needs: {},
    when: derived([registrations.view], ({ records }) => records.some(savedFunding)),
    every: L1_RECEIPT_POLL_MS,
    whenHidden: "pause",
    backoff: { baseMs: L1_RECEIPT_POLL_MS, maxMs: 300_000 },
    async run({ signal }) {
      const saved = registrations.view.get().records.filter(savedFunding)
      const settled = Promise.all(saved.map((r) => settle(r, r.submittedFunding!)))
      await within(settled, "registrationSavedFunding", { signal })
    },
  })
}

export type EntryReads = StageReads & {
  sweepFee: QueryEntry<bigint>
  registrationSchedule: QueryEntry<RegistrationSchedule | null>
  registrationRecovery: Pick<RegistrationRecovery, "refunded">
}

export function pendingEntry(
  rules: AdmissionRules,
  own: EntryReads,
  record: PendingRegistrationRecord,
  nowMs: number,
  linkFunds: (record: PendingRegistrationRecord) => boolean,
) {
  const terms = record.terms ?? null
  const deposit = selectSipaDeposit(own.sipaDeposits.view.get(), record.sipaAddress)
  const earned = expectsEarned(record)
  const signedWaiver = terms?.fee !== undefined ? terms.feeWaived === true : undefined
  return selectPendingEntry({
    record,
    terms,
    stage: readRegistrationStage(own, record),
    paylinkStashed: linkFunds(record),
    depositAdmitted: depositAdmitted(rules, record, deposit),
    refunded: own.registrationRecovery.refunded(record),
    depositSeen: depositShown(rules, deposit),
    shown: depositShown(rules, deposit),
    sweepFee: valueOf(own.sweepFee),
    expectedEarned: earned,
    feeWaived: !termsUnpriced(terms) && (signedWaiver ?? earned),
    signedQuote: signedSchedule(terms),
    claimDeadline: terms?.deadline || undefined,
    registrationsPaused: signedWithoutSchedule(terms) && valueOf(own.registrationSchedule) === null,
    earnedAsk: rules.askedTotal("earned_tag"),
    nowMs,
  })
}

export function registrationEntry(
  rules: AdmissionRules,
  own: EntryReads & {
    registrations: Pick<RegistrationStore, "view">
    linkFunds(record: PendingRegistrationRecord): boolean
    now(): number
    confirmTag(record: PendingRegistrationRecord): Promise<void>
  },
): Task {
  return task("registrationEntry", {
    needs: {},
    every: 5_000,
    whenHidden: "pause",
    backoff: { baseMs: 5_000, maxMs: 60_000 },
    async run({ signal }) {
      const records = await within(loadRecords(own.registrations.view), "registrations", { signal })
      const record = currentRegistration(records)
      if (!record || record.tagConfirmed === true) return
      const prices: QueryEntry<unknown>[] = []
      if (expectsEarned(record)) prices.push(own.sweepFee)
      if (signedWithoutSchedule(record.terms)) prices.push(own.registrationSchedule)
      await Promise.all(prices.map((r) => r.read(signal)))
      if (!pendingEntry(rules, own, record, own.now(), own.linkFunds).settles) return
      await within(own.confirmTag(record), "registrationEntry", { signal })
    },
  })
}

export function settledRegistration(
  rules: AdmissionRules,
  records: readonly PendingRegistrationRecord[],
  deposits: readonly SipaDeposit[],
): PendingRegistrationRecord | null {
  const newest = records.reduce<PendingRegistrationRecord | null>(
    (a, r) => (!a || r.startTime > a.startTime ? r : a),
    null,
  )
  if (!newest || newest.notice?.recovery) return null
  const deposit = selectSipaDeposit({ records: deposits }, newest.sipaAddress)
  const settled = newest.phase === "confirmed" || newest.phase === "funded"
  return settled || depositAdmitted(rules, newest, deposit) ? newest : null
}

export function registrationIdentity(
  rules: AdmissionRules,
  own: {
    registrations: Pick<RegistrationStore, "view">
    sipaDeposits: Pick<SipaDeposits, "view">
    identity: ReadonlyStore<IdentityView>
    signedIn(): boolean
    save(identity: WalletIdentity): Promise<void>
    now(): number
  },
): Task {
  return task("registrationIdentity", {
    needs: {},
    every: 5_000,
    whenHidden: "pause",
    backoff: { baseMs: 5_000, maxMs: 60_000 },
    async run({ signal }) {
      const { registrations, sipaDeposits } = own
      const read = Promise.all([loadRecords(registrations.view), loadRecords(sipaDeposits.view)])
      const record = settledRegistration(
        rules,
        ...(await within(read, "registrations", { signal })),
      )
      const identity = own.identity.get()
      if (!record || !identity.loaded || identity.failed || !own.signedIn()) return
      if (identity.value?.handle === record.tag) return
      const saved = own.save({
        handle: record.tag,
        address: record.l2Address,
        claimedAt: own.now(),
        ...(record.phase === "confirmed" ? {} : { pending: true }),
      })
      await within(saved, "registrationIdentity", { signal })
    },
  })
}

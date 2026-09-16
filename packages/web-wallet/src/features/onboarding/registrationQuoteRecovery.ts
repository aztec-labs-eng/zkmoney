import { useEffect, useSyncExternalStore } from "react"
import { decodeEventLog, erc20Abi, formatUnits, type Address, type Hash } from "viem"
import { DEFAULT_DECIMALS, REGISTRATION_EARNED_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import {
  SIPADepositStore,
  type PendingRegistrationRecord,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { getConfig, type WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { healRegistrationDeposits } from "./registrationDepositSeed"
import type { RegistrationTerms } from "./registrationTerms"
import { getPendingStore } from "./webRegistration"

/**
 * A deposit whose committed fee cannot use the earned quote needs a refund first, then a restart.
 * `reached` is whether anything arrived at the address or was refunded from it: a live balance,
 * the funded stamp, the admission receipt or the confirmed refund. The receipt does not survive a
 * sign-out; the balance and the refund do. `sweepFee` is the deployed relayer cut a committed fee
 * must clear for its sweep to land at all; a fee below it needs the refund whatever it covers.
 */
export function registrationNeedsRefund(
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  reached: boolean,
  sweepFee?: bigint,
): boolean {
  if (
    !reached ||
    record.sweptAt !== undefined ||
    record.sweepTxHash ||
    (record.phase !== "awaiting_deposit" && record.phase !== "funded")
  )
    return false
  const fee = record.fee ?? terms?.fee
  if (fee === undefined) return true
  if (sweepFee !== undefined && BigInt(fee) < sweepFee) return true
  const matches = terms?.fee === fee && terms.minDeposit !== undefined
  const total = BigInt(fee) + (matches ? BigInt(terms.minDeposit!) : 0n)
  if (
    matches &&
    (record.fundedAt !== undefined ||
      record.phase === "funded" ||
      BigInt(terms.depositAmount ?? "0") >= total)
  )
    return false
  return (
    total > REGISTRATION_EARNED_DEPOSIT_TOTAL ||
    BigInt(fee) >= REGISTRATION_EARNED_DEPOSIT_TOTAL ||
    (terms?.fee !== undefined && terms.fee !== fee)
  )
}

function assertCurrent(record: PendingRegistrationRecord, config: WebWalletConfig): void {
  const current = getPendingStore().get(record.account)
  if (config.l1ChainId !== record.l1ChainId)
    throw new Error("Switch to the registration network first.")
  if (
    !current ||
    current.sipaAddress !== record.sipaAddress ||
    current.nameHash !== record.nameHash ||
    current.l2Address !== record.l2Address ||
    current.fee !== record.fee ||
    current.depositToken !== record.depositToken ||
    current.beneficiary !== record.beneficiary ||
    current.sweptAt !== undefined ||
    current.sweepTxHash ||
    (current.phase !== "awaiting_deposit" && current.phase !== "funded")
  ) {
    throw new Error("This registration changed. Reopen its status before continuing.")
  }
}

function depositMatches(record: PendingRegistrationRecord, deposit: SIPADepositRecord): boolean {
  return (
    deposit.l1ChainId === record.l1ChainId &&
    deposit.recipientL2Address?.toLowerCase() === record.l2Address.toLowerCase() &&
    deposit.tokenAddress?.toLowerCase() === record.depositToken.toLowerCase()
  )
}

function assertDeposit(
  record: PendingRegistrationRecord,
  deposit: SIPADepositRecord | null,
): asserts deposit is SIPADepositRecord {
  if (!deposit || !depositMatches(record, deposit)) {
    throw new Error(
      "The original deposit details are not available yet. Unlock this wallet and try again.",
    )
  }
}

/** The record's deposit was recovered in a confirmed L1 transaction, per the persisted deposit record. */
export function registrationRefunded(record: PendingRegistrationRecord): boolean {
  const deposit = SIPADepositStore.get(webStorage).get(record.sipaAddress as Address)
  return (
    deposit !== null &&
    depositMatches(record, deposit) &&
    deposit.phase === "recovered" &&
    !!deposit.recoveryTxHash
  )
}

const reconciling = new Map<string, Promise<void>>()

/**
 * Settle a refund whose receipt wait did not finish: the hash is stamped at submission, the
 * `recovered` phase only on confirmation. Reads the receipt once per hash; a reverted one is
 * unstamped so the address can be recovered again.
 */
export function reconcileRegistrationRefund(
  record: PendingRegistrationRecord,
  config: WebWalletConfig,
): Promise<void> {
  const store = SIPADepositStore.get(webStorage)
  const deposit = store.get(record.sipaAddress as Address)
  const hash = deposit?.recoveryTxHash
  if (
    !deposit ||
    !hash ||
    !depositMatches(record, deposit) ||
    deposit.phase === "recovered" ||
    config.l1ChainId !== record.l1ChainId
  )
    return Promise.resolve()
  const key = `${deposit.sipaAddress.toLowerCase()}:${hash}`
  let inflight = reconciling.get(key)
  if (!inflight) {
    inflight = l1PublicClient(config)
      .getTransactionReceipt({ hash })
      .then(async (receipt) => {
        if (receipt.status === "success")
          await store.upsert(deposit.sipaAddress, { phase: "recovered", recoveryTxHash: hash })
        else
          await store.upsert(deposit.sipaAddress, {
            phase: deposit.phase,
            recoveryTxHash: undefined,
          })
      })
      .catch(() => undefined)
      .finally(() => reconciling.delete(key))
    reconciling.set(key, inflight)
  }
  return inflight
}

export function useRegistrationRefunded(record: PendingRegistrationRecord | null): boolean {
  const store = SIPADepositStore.get(webStorage)
  useEffect(() => {
    if (record === null) return
    void store.load().then(() => reconcileRegistrationRefund(record, getConfig()))
  }, [store, record])
  return useSyncExternalStore(
    (notify) => store.onListChanged(notify),
    () => record !== null && registrationRefunded(record),
  )
}

export interface RegistrationRefund {
  /** What the refund moved off the address, read from its transaction. */
  amount: bigint
  txHash: Hash
}

/** An address the earned quote cannot use may be replaced outright only while nothing reached it. */
export async function assertRegistrationUnfunded(
  record: PendingRegistrationRecord,
  config: WebWalletConfig,
): Promise<void> {
  assertCurrent(record, config)
  const reached = "A deposit reached this address. Recover it before requesting a new address."
  if (record.phase !== "awaiting_deposit" || record.fundedAt !== undefined) throw new Error(reached)
  const balance = await l1PublicClient(config).readContract({
    address: record.depositToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [record.sipaAddress as Address],
  })
  if (balance !== 0n) throw new Error(reached)
  assertCurrent(record, config)
}

/** Reconstruct the original recovery inputs; never derive them from a replacement quote. */
export async function prepareRegistrationRefund(
  record: PendingRegistrationRecord,
  config: WebWalletConfig,
): Promise<SIPADepositRecord> {
  assertCurrent(record, config)
  await healRegistrationDeposits(config)
  const store = SIPADepositStore.get(webStorage)
  await store.load()
  const deposit = store.get(record.sipaAddress as Address)
  assertDeposit(record, deposit)
  const balance = await l1PublicClient(config).readContract({
    address: record.depositToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [record.sipaAddress as Address],
  })
  if (balance === 0n)
    throw new Error("No funds remain at this address. Check its recovery or registration status.")
  assertCurrent(record, config)
  return { ...deposit, amount: formatUnits(balance, DEFAULT_DECIMALS) }
}

/** Only a confirmed token refund and an empty old address allow a new registration address. */
export async function assertRegistrationRefunded(
  record: PendingRegistrationRecord,
  config: WebWalletConfig,
): Promise<RegistrationRefund> {
  assertCurrent(record, config)
  const store = SIPADepositStore.get(webStorage)
  await store.load()
  await reconcileRegistrationRefund(record, config)
  const deposit = store.get(record.sipaAddress as Address)
  assertDeposit(record, deposit)
  if (deposit.phase !== "recovered" || !deposit.recoveryTxHash)
    throw new Error("Recover the original deposit before requesting a new address.")
  const client = l1PublicClient(config)
  const [receipt, balance] = await Promise.all([
    client.getTransactionReceipt({ hash: deposit.recoveryTxHash }),
    client.readContract({
      address: record.depositToken,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [record.sipaAddress as Address],
    }),
  ])
  let refunded = 0n
  if (receipt.status === "success") {
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== record.depositToken.toLowerCase()) continue
      try {
        const event = decodeEventLog({
          abi: erc20Abi,
          eventName: "Transfer",
          data: log.data,
          topics: log.topics,
        })
        if (event.args.from.toLowerCase() === record.sipaAddress.toLowerCase())
          refunded += event.args.value
      } catch {
        /* Not a Transfer. */
      }
    }
  }
  if (refunded === 0n || balance !== 0n)
    throw new Error(
      "The original refund is not complete. Check it before requesting a new address.",
    )
  assertCurrent(record, config)
  return { amount: refunded, txHash: deposit.recoveryTxHash }
}

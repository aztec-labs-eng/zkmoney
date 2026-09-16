import { decodeEventLog, erc20Abi, formatUnits, type Address } from "viem"
import { DEFAULT_DECIMALS, REGISTRATION_EARNED_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import {
  SIPADepositStore,
  type PendingRegistrationRecord,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { healRegistrationDeposits } from "./registrationDepositSeed"
import type { RegistrationTerms } from "./registrationTerms"
import { getPendingStore } from "./webRegistration"

/** A paid admission whose committed fee cannot use the earned quote needs a refund first. */
export function registrationNeedsRefund(
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  admitted: boolean,
): boolean {
  if (
    !admitted ||
    record.sweptAt !== undefined ||
    record.sweepTxHash ||
    (record.phase !== "awaiting_deposit" && record.phase !== "funded")
  )
    return false
  const fee = record.fee ?? terms?.fee
  if (fee === undefined) return true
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

function assertDeposit(
  record: PendingRegistrationRecord,
  deposit: SIPADepositRecord | null,
): asserts deposit is SIPADepositRecord {
  if (
    !deposit ||
    deposit.l1ChainId !== record.l1ChainId ||
    deposit.recipientL2Address?.toLowerCase() !== record.l2Address.toLowerCase() ||
    deposit.tokenAddress?.toLowerCase() !== record.depositToken.toLowerCase()
  ) {
    throw new Error(
      "The original deposit details are not available yet. Unlock this wallet and try again.",
    )
  }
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
): Promise<void> {
  assertCurrent(record, config)
  const store = SIPADepositStore.get(webStorage)
  await store.load()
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
  const transferred =
    receipt.status === "success" &&
    receipt.logs.some((log) => {
      if (log.address.toLowerCase() !== record.depositToken.toLowerCase()) return false
      try {
        const event = decodeEventLog({
          abi: erc20Abi,
          eventName: "Transfer",
          data: log.data,
          topics: log.topics,
        })
        return (
          event.args.from.toLowerCase() === record.sipaAddress.toLowerCase() &&
          event.args.value > 0n
        )
      } catch {
        return false
      }
    })
  if (!transferred || balance !== 0n)
    throw new Error(
      "The original refund is not complete. Check it before requesting a new address.",
    )
  assertCurrent(record, config)
}

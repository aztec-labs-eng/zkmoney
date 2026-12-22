import type { Address } from "viem"
import type { WithdrawalRecord } from "./types"

export interface WithdrawalRecipients {
  release: Address
  final: Address
  viaEscrow: boolean
}

type WithdrawalRecipientFields = Pick<
  WithdrawalRecord,
  "recipient" | "swapOutput" | "swapEscrow" | "bridgeOut" | "executorSwap" | "executorUnwrap"
>

export function withdrawalRecipients(record: WithdrawalRecipientFields): WithdrawalRecipients {
  const escrow = record.swapOutput ? record.swapEscrow : undefined
  return {
    release:
      escrow ??
      record.bridgeOut?.executor ??
      record.executorSwap?.executor ??
      record.executorUnwrap?.executor ??
      record.recipient,
    final: record.recipient,
    viaEscrow: escrow !== undefined,
  }
}

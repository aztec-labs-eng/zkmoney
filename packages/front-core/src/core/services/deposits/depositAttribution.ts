import type { SIPADepositRecord } from "./SIPADepositStore"

/**
 * On-chain funder + funding tx for deposit detail surfaces. Prefers the
 * Transfer sender (the on-chain truth) over the connected-session wallet.
 */
export function depositAttribution(record: SIPADepositRecord): {
  funder?: string
  fundingTxHash?: string
} {
  return {
    funder: record.fundingFromAddress ?? record.walletAddress,
    fundingTxHash: record.fundingTxHash,
  }
}

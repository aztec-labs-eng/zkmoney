/**
 * How a paylink-funded signup splits the note: the claim burns a slice to the registration SIPA
 * covering the signed floor (sweep fee when the tag is waived), the portal cut, a dust remainder,
 * and the withdraw tips. The rest of the note stays with the new account as opening balance.
 */
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  GOLDEN_TICKET_PROVER_TIP,
  REGISTRATION_FEE,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"

/** What the voucher burns to the SIPA so the sweep can register the name. */
export function registrationSliceGross(minimum: bigint, fee: bigint, fundingCut: bigint): bigint {
  return (
    minimum +
    fee +
    fundingCut +
    GOLDEN_TICKET_BRIDGE_REMAINDER +
    WITHDRAW_PROCESSOR_TIP +
    GOLDEN_TICKET_PROVER_TIP
  )
}

/** Sweep (or tag) fee, portal cut, processor tip, and prover tip — the amounts that do not return. */
export function paylinkNetToWallet(paylink: bigint, fee: bigint, fundingCut: bigint): bigint {
  const costs = fee + fundingCut + WITHDRAW_PROCESSOR_TIP + GOLDEN_TICKET_PROVER_TIP
  return paylink > costs ? paylink - costs : 0n
}

export interface PaylinkSignupQuote {
  paylink?: bigint
  youReceive?: bigint
  tagWaived: boolean
  tagFee: bigint
  networkFee: bigint
  provingFee: bigint
  slice: bigint
  /** The note can cover the SIPA burn. Unknown amount is treated as covering. */
  covers: boolean
}

export function paylinkSignupQuote(args: {
  paylink?: bigint
  minimum: bigint
  fee: bigint
  fundingCut: bigint
}): PaylinkSignupQuote {
  const slice = registrationSliceGross(args.minimum, args.fee, args.fundingCut)
  const tagWaived = args.fee < REGISTRATION_FEE
  return {
    paylink: args.paylink,
    youReceive:
      args.paylink === undefined
        ? undefined
        : paylinkNetToWallet(args.paylink, args.fee, args.fundingCut),
    tagWaived,
    tagFee: tagWaived ? 0n : args.fee,
    networkFee: args.fundingCut + WITHDRAW_PROCESSOR_TIP + (tagWaived ? args.fee : 0n),
    provingFee: GOLDEN_TICKET_PROVER_TIP,
    slice,
    covers: args.paylink === undefined || args.paylink > slice,
  }
}

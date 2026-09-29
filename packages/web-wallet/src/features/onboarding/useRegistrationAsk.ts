import type { PendingRegistrationRecord } from "@obsidion/front-core"
import type { RegistrationKind, RegistrationSchedule } from "@obsidion/core/types"
import { useCallback, useState } from "react"
import type { WebWalletConfig } from "../../config/env"
import {
  quotedRegistrationKind,
  registrationKind,
  registrationQuote,
  scheduleForRecord,
  signedWithoutSchedule,
  termsUnpriced,
  useChainReadRetry,
  useDepositSkim,
  useRegistrationSchedule,
  useRegistrationTerms,
  useSweepDeductions,
  type RegistrationQuote,
  type RegistrationTerms,
} from "./registrationTerms"

/** What one open registration is asked to deposit, priced from the same reads on every surface. */
export interface RegistrationAsk {
  terms: RegistrationTerms | null
  /** The signed quote waives the tag price. An unpriced quote cannot waive a fee it never priced. */
  feeWaived: boolean
  /** The schedule pricing this registration, once one names the committed fee. */
  schedule: RegistrationSchedule | undefined
  /** The relayer's sweep fee. Undefined until read. */
  sweepFee: bigint | undefined
  /** The portal's funding cut. Undefined until read. */
  fpcCut: bigint | undefined
  /** The kind the quote is priced on. Undefined while a waiver's floor cannot be priced against the cut. */
  quotedKind: RegistrationKind | undefined
  /** The kind to show: the quoted one, else what the waiver alone says. */
  kind: RegistrationKind
  /** The figures to ask for. Undefined while the kind is undecided. */
  quote: RegistrationQuote | undefined
  /** No schedule is being read for this registration, and none is outstanding. */
  scheduleUnavailable: boolean
  /** The deployment prices no registration at all. */
  paused: boolean
}

/**
 * The chain reads and the quote rules behind one registration's ask, so Home's hero and the
 * activation sheet quote the same figures. `enabled` holds the reads back while nothing shows them.
 */
export function useRegistrationAsk(
  config: WebWalletConfig,
  record: PendingRegistrationRecord | null,
  enabled = record !== null,
): RegistrationAsk {
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const unsignedFallback = signedWithoutSchedule(terms)
  const [readAttempt, setReadAttempt] = useState(0)
  const retryReads = useCallback(() => setReadAttempt((n) => n + 1), [])
  const sweepDeductions = useSweepDeductions(config, record?.depositToken, enabled, readAttempt)
  const sweepFee = useDepositSkim(config, enabled, readAttempt)
  const chainAmounts = useRegistrationSchedule(
    config,
    enabled && unsignedFallback,
    readAttempt,
    sweepFee,
  )
  useChainReadRetry(
    enabled &&
      ((unsignedFallback && chainAmounts === undefined) ||
        sweepFee === undefined ||
        sweepDeductions === undefined),
    retryReads,
  )

  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const schedule = scheduleForRecord(
    terms,
    unsignedFallback ? chainAmounts ?? undefined : undefined,
    record?.fee !== undefined ? BigInt(record.fee) : undefined,
  )
  const fpcCut = sweepDeductions?.fpcCut
  const quotedKind = quotedRegistrationKind(feeWaived, schedule, fpcCut)
  const quote =
    quotedKind === undefined ? undefined : registrationQuote(schedule, quotedKind, fpcCut)
  return {
    terms,
    feeWaived,
    schedule,
    sweepFee,
    fpcCut,
    quotedKind,
    kind: quotedKind ?? registrationKind(feeWaived),
    quote,
    scheduleUnavailable:
      schedule === undefined && !(unsignedFallback && chainAmounts === undefined),
    paused: unsignedFallback && chainAmounts === null,
  }
}

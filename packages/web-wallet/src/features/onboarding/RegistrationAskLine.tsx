import { useCallback, useState } from "react"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { ticketActivation } from "../paylink/ticketContinuation"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import { useOpenRegistration } from "./openRegistration"
import {
  quoteExpired,
  quotedRegistrationKind,
  registrationQuote,
  scheduleForRecord,
  signedWithoutSchedule,
  termsUnpriced,
  useChainReadRetry,
  useDepositSkim,
  useRegistrationSchedule,
  useRegistrationTerms,
  useSweepDeductions,
} from "./registrationTerms"
import { signedSchedule } from "./registrationAsk"
import { formatDepositDue } from "./steps/DepositTermsRows"
import { useRegistrationPublishStalled } from "./webRegistration"

/** The registration's ask on the deposit screen, priced as the registration sheet prices it. */
export function RegistrationAskLine() {
  const config = getConfig()
  const record = useOpenRegistration()?.record ?? null
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const unsignedFallback = signedWithoutSchedule(terms)
  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const [readAttempt, setReadAttempt] = useState(0)
  const retryReads = useCallback(() => setReadAttempt((n) => n + 1), [])
  const readCut =
    record !== null && feeWaived && (signedSchedule(terms) !== undefined || unsignedFallback)
  const readSchedule = record !== null && unsignedFallback
  const deductions = useSweepDeductions(config, record?.depositToken, readCut, readAttempt)
  const sweepFee = useDepositSkim(config, readSchedule, readAttempt)
  const chainAmounts = useRegistrationSchedule(config, readSchedule, readAttempt, sweepFee)
  useChainReadRetry(
    (readCut && deductions === undefined) || (readSchedule && chainAmounts === undefined),
    retryReads,
  )
  const stalled = useRegistrationPublishStalled(record)
  if (!record || stalled || record.l1ChainId !== config.l1ChainId) return null
  if (quoteExpired(terms, Date.now()) || (unsignedFallback && chainAmounts === null)) return null
  if (ticketActivation(record, terms, getWithdrawalStore().list())) return null
  const schedule = scheduleForRecord(
    terms,
    unsignedFallback ? chainAmounts ?? undefined : undefined,
    record.fee !== undefined ? BigInt(record.fee) : undefined,
  )
  const kind = quotedRegistrationKind(feeWaived, schedule, deductions?.fpcCut)
  const total = kind && registrationQuote(schedule, kind, deductions?.fpcCut).total
  return (
    <p className="ww-deposit__ask" data-testid="deposit-registration-ask">
      {total === undefined ? (
        "Checking how much to deposit…"
      ) : (
        <>
          Deposit at least{" "}
          <strong>{formatDepositDue(total, tokenDecimalsForNetwork(config.network))}</strong> to
          register your tag and activate your account.
        </>
      )}
    </p>
  )
}

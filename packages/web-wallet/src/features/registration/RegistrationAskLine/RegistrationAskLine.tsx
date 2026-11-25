import type { Address } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { isTicketSignup, quoteExpired } from "@obsidion/front-core"
import { useOpenRegistration } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import {
  quotedRegistrationKind,
  registrationQuote,
  scheduleForRecord,
  signedWithoutSchedule,
  termsUnpriced,
  type RegistrationAsk,
} from "@obsidion/wallet-features/registration/registrationAsk"
import { useRegistrationTerms } from "@obsidion/wallet-features/flows/registration/useRegistrationTerms"
import { askRules } from "../../../app/askRules"
import { useRegistrationPricing } from "@obsidion/wallet-features/flows/registration/useRegistrationPricing"
import {
  formatDepositDue,
  formatDepositSeen,
} from "@obsidion/wallet-features/registration/depositAmounts"
import { useDepositWatch } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import { useDepositShown } from "@obsidion/wallet-features/flows/registration/useDepositAdmission"
import { useRegistrationPublishStalled } from "@obsidion/wallet-features/flows/registration/useRegistrationEscalated"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import copy from "@obsidion/wallet-features/registration/RegistrationAskLine/RegistrationAskLine.copy"

/**
 * The open registration's ask, priced as the registration sheet prices it, and what its address
 * already holds. Null where the deposit surfaces send the user elsewhere.
 */
export function useRegistrationAsk(): RegistrationAsk | null {
  const session = useSession()
  const record = useOpenRegistration(session)?.record ?? null
  const terms = useRegistrationTerms(session, record?.account, record?.tag)
  const unsignedFallback = signedWithoutSchedule(terms)
  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const readSchedule = record !== null && unsignedFallback
  const chainAmounts = useRegistrationPricing(session, readSchedule, readSchedule).schedule
  const watch = useDepositWatch(session, record ? (record.sipaAddress as Address) : null)
  const stalled = useRegistrationPublishStalled(session, record)
  const recorded = useDepositShown(session, record)
  if (!record || stalled) return null
  if (quoteExpired(terms, Date.now()) || (unsignedFallback && chainAmounts === null)) return null
  // A link's claim funds a ticket signup: no deposit is asked of the user.
  if (isTicketSignup(terms ?? undefined)) return null
  const schedule = scheduleForRecord(
    terms,
    unsignedFallback ? chainAmounts ?? undefined : undefined,
    record.fee !== undefined ? BigInt(record.fee) : undefined,
  )
  const kind = quotedRegistrationKind(askRules, feeWaived, schedule)
  const quote = kind && registrationQuote(askRules, schedule, kind)
  const total = quote?.total
  const floor = quote?.floor
  const seen = watch.balance > recorded ? watch.balance : recorded
  const remaining = total !== undefined && seen > 0n && seen < total ? total - seen : undefined
  const feeOwed = record.fee !== undefined ? BigInt(record.fee) : schedule?.fee
  return { total, floor, spent: feeOwed, seen, remaining }
}

/** The registration's ask on the deposit screen, less what its address already holds. */
export function RegistrationAskLine() {
  const ask = useRegistrationAsk()
  const decimals = tokenDecimalsForNetwork(useSession().page.config.network)
  if (!ask) return null
  return (
    <p className="ww-deposit__ask" data-testid="deposit-registration-ask">
      {ask.total === undefined ? (
        copy.checking
      ) : ask.remaining !== undefined ? (
        <>
          {fmt(copy.partial.lead, {
            seen: formatDepositSeen(ask.seen, decimals),
            total: formatDepositDue(ask.total, decimals),
          })}
          <strong>{formatDepositDue(ask.remaining, decimals)}</strong>
          {copy.partial.tail}
        </>
      ) : (
        <>
          {copy.full.lead}
          <strong>{formatDepositDue(ask.total, decimals)}</strong>
          {copy.full.tail}
        </>
      )}
    </p>
  )
}

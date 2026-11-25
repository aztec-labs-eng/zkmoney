import { useState, type ComponentProps } from "react"
import { depositOwed, registrationDepositRow, registrationForFeed } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { RegistrationDepositDetailModal } from "./RegistrationDepositDetailModal/RegistrationDepositDetailModal"
import { useFundingTransfer } from "@obsidion/wallet-features/flows/registration/useFundingTransfer"
import { useSession } from "../../session/session"
import { DETECTING_AMOUNT } from "../../ui/screens/activityView"
import {
  useDepositAdmission,
  useDepositShown,
} from "@obsidion/wallet-features/flows/registration/useDepositAdmission"
import { signedWithoutSchedule } from "@obsidion/wallet-features/registration/registrationAsk"
import {
  registrationDepositEntry,
  registrationDepositPricing,
  type DepositTokenAmount,
} from "@obsidion/wallet-features/onboarding/registrationDepositEntry"
import { useRegistrationTerms } from "@obsidion/wallet-features/flows/registration/useRegistrationTerms"
import { admissionRules, askRules } from "../../app/askRules"
import { useRegistrationPricing } from "@obsidion/wallet-features/flows/registration/useRegistrationPricing"
import { formatTokenAmount } from "../deposit/DepositTermsRows/DepositTermsRows"
import { useDepositWatch } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import { useRegistrationStage } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"

/** The feed's placeholder, re-exported: the registration surfaces speak the same words as the rail. */
export { DETECTING_AMOUNT }

export interface RegistrationDepositEntry {
  ts: number
  /** The registration's address, so the feed can tell a burn from this wallet funded it. */
  sipaAddress: string
  tag: string
  /** The row's figure. */
  amount: string
  open(): void
  /** The detail the row opened, while it is open; hosted with the feed's other modals. */
  detail: ComponentProps<typeof RegistrationDepositDetailModal> | null
}

/**
 * The registration deposit as a pending row in the activity feed, read from the registration
 * record: once a deposit has been seen at the address, a "Registration deposit" row opens its
 * detail (pay QR + address inline while the address still needs funds), and stays after the name
 * confirms until the SIPA rail's own deposit row takes over.
 */
export function useRegistrationDepositEntry(): RegistrationDepositEntry | null {
  const session = useSession()
  const { config } = session.page
  const { records: registrations } = useStore(session.registrations.view)
  const sipaDeposits = useStore(session.sipaDeposits.view)
  const identity = useStore(session.identity).value
  const record = registrationForFeed({ registrations, sipaDeposits, identity })
  const stage = useRegistrationStage(session, record)
  const depositAdmitted = useDepositAdmission(session, record)
  const shown = useDepositShown(session, record)
  const terms = useRegistrationTerms(session, record?.account, record?.tag)
  const unsignedFallback = signedWithoutSchedule(terms)
  // The detail this row opens is priced off the same reads, so they are held here and handed down.
  const { sweepFee, schedule: chainAmounts } = useRegistrationPricing(
    session,
    record !== null,
    unsignedFallback,
  )
  // Before the sweep the address still holds the deposit; after it, the SIPA record or the funding
  // transfer do.
  const watch = useDepositWatch(
    session,
    record && stage != null && depositOwed(stage) ? (record.sipaAddress as never) : null,
  )
  const live = watch.balance
  const funding = useFundingTransfer(session, record)
  const [open, setOpen] = useState(false)
  // Unknown while the withdrawals load: the row waits.
  if (!record || stage == null) return null
  const pricing = registrationDepositPricing(askRules, {
    record,
    terms,
    unsignedFallback,
    chainAmounts,
  })
  const row = registrationDepositRow(sipaDeposits, record, stage, {
    live,
    funding,
    shown,
    depositAdmitted,
    floor: pricing.quote.floor,
    feeOwed: pricing.feeOwed,
  })
  if (!row.seen) return null
  const entry = registrationDepositEntry(
    admissionRules,
    {
      record,
      row,
      pricing,
      network: config.network,
      unsignedFallback,
      chainAmounts,
      depositAdmitted,
      sweepFee,
      live,
      heldToken: watch.token,
      funding,
    },
    DETECTING_AMOUNT,
  )
  const words = (figure: DepositTokenAmount | undefined) =>
    figure && formatTokenAmount(figure.amount, figure.decimals, figure.symbol)
  return {
    ts: entry.ts,
    sipaAddress: record.sipaAddress,
    tag: record.tag,
    amount: entry.amount,
    open: () => setOpen(true),
    detail: open
      ? {
          record,
          terms,
          funding,
          sweepFee,
          amount: entry.label,
          deposited: words(entry.deposited),
          fee: words(entry.fee),
          feeWaived: terms?.feeWaived,
          pay: entry.pay,
          onClose: () => setOpen(false),
        }
      : null,
  }
}

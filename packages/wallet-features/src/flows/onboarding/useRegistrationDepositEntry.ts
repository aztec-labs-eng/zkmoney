import { useState } from "react"
import type { Address } from "viem"
import type { RegistrationKind } from "@obsidion/core/types"
import {
  depositOwed,
  registrationDepositRow,
  registrationForFeed,
  type fundingTransfers,
  type Page,
  type PendingRegistrationRecord,
  type RegistrationFunding,
  type RegistrationTerms,
  type Session,
  type Task,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useFundingTransfer } from "../registration/useFundingTransfer"
import { useDepositAdmission, useDepositShown } from "../registration/useDepositAdmission"
import { signedWithoutSchedule } from "../../registration/registrationAsk"
import {
  registrationDepositEntry,
  registrationDepositPricing,
  type DepositTokenAmount,
} from "../../onboarding/registrationDepositEntry"
import { useRegistrationTerms } from "../registration/useRegistrationTerms"
import { useRegistrationPricing } from "../registration/useRegistrationPricing"
import { useDepositWatch } from "../sipa/useDepositWatch"
import { useRegistrationStage } from "../registration/useOpenRegistration"
import type { OpenRegistrationReads } from "../registration/openRegistration"
import type { RegistrationPricing } from "../registration/registrationPricing"
import type { sipaPipeline } from "../deposit/sipaTasks"

/** What the entry reads of the session: its own reads and those of the hooks it calls. */
type DepositEntrySession = OpenRegistrationReads &
  Pick<Session, "wake"> &
  RegistrationPricing & {
    sipaPipeline: ReturnType<typeof sipaPipeline> | null
    fundingTransfers: ReturnType<typeof fundingTransfers>
    tasks: { sipaCheck: Task | null }
    page: Pick<Page, "config" | "platform">
  }

/** What the view hands the entry: the feed's placeholder and how it words a token amount. */
export interface RegistrationDepositWords {
  /** The feed's placeholder for a figure still being read. */
  detecting: string
  formatTokenAmount(amount: bigint, decimals: number, symbol: string): string
}

/** The detail the row opens; the web's RegistrationDepositDetailModal takes it as its props. */
export interface RegistrationDepositDetail {
  record: PendingRegistrationRecord
  terms: RegistrationTerms | null
  /** Undefined while the funding read is out; null when nothing reached the address. The gross row
   *  waits for a value. */
  funding?: RegistrationFunding | null
  /** The relayer's cut on a sweep. Undefined until it is known; the refund verdict waits on it
   *  rather than guessing. */
  sweepFee?: bigint
  /** Headline figure, as the feed row shows it: the credit the sweep produces. */
  amount?: string
  /** What the sender actually put at the address (gross), when known. */
  deposited?: string
  /** The fee the deposit covers; absent until the schedule that prices it is known. */
  fee?: string
  /** An earned tag's: its fee row says the tag price was waived. */
  feeWaived?: boolean
  /** Set while the address still needs funds: renders the pay QR + address inline. */
  pay?: {
    token: Address
    chainId: number
    total: bigint
    tokenSymbol: string
    kind?: RegistrationKind
    /** The token already at the address; a top-up stays in it. */
    heldToken?: Address
    /** What `total` covers, for a first payment. */
    terms?: NonNullable<ReturnType<typeof registrationDepositEntry>["pay"]>["terms"]
  }
  onClose: () => void
}

export interface RegistrationDepositEntry {
  ts: number
  /** The registration's address, so the feed can tell a burn from this wallet funded it. */
  sipaAddress: string
  tag: string
  /** The row's figure. */
  amount: string
  open(): void
  /** The detail the row opened, while it is open; hosted with the feed's other modals. */
  detail: RegistrationDepositDetail | null
}

/**
 * The registration deposit as a pending row in the activity feed, read from the registration
 * record: once a deposit has been seen at the address, a "Registration deposit" row opens its
 * detail (pay QR + address inline while the address still needs funds), and stays after the name
 * confirms until the SIPA rail's own deposit row takes over.
 */
export function useRegistrationDepositEntry(
  session: DepositEntrySession,
  wording: RegistrationDepositWords,
): RegistrationDepositEntry | null {
  const { config, platform } = session.page
  const { askRules, admissionRules } = platform.registrationAsks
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
    wording.detecting,
  )
  const words = (figure: DepositTokenAmount | undefined) =>
    figure && wording.formatTokenAmount(figure.amount, figure.decimals, figure.symbol)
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

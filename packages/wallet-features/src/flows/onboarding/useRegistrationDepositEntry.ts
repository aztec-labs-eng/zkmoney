import { useState } from "react"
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

type DepositEntrySession = OpenRegistrationReads &
  Pick<Session, "wake"> &
  RegistrationPricing & {
    sipaPipeline: ReturnType<typeof sipaPipeline> | null
    fundingTransfers: ReturnType<typeof fundingTransfers>
    tasks: { sipaCheck: Task | null }
    page: Pick<Page, "config" | "platform">
  }

export interface RegistrationDepositWords {
  detecting: string
  formatTokenAmount(amount: bigint, decimals: number, symbol: string): string
}

export interface RegistrationDepositDetail {
  record: PendingRegistrationRecord
  terms: RegistrationTerms | null
  funding?: RegistrationFunding | null
  sweepFee?: bigint
  amount?: string
  deposited?: string
  fee?: string
  feeWaived?: boolean
  onClose: () => void
}

export interface RegistrationDepositEntry {
  ts: number
  sipaAddress: string
  tag: string
  amount: string
  open(): void
  detail: RegistrationDepositDetail | null
}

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
  const { sweepFee, schedule: chainAmounts } = useRegistrationPricing(
    session,
    record !== null,
    unsignedFallback,
  )
  const watch = useDepositWatch(
    session,
    record && stage != null && depositOwed(stage) ? (record.sipaAddress as never) : null,
  )
  const live = watch.balance
  const funding = useFundingTransfer(session, record)
  const [open, setOpen] = useState(false)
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
          onClose: () => setOpen(false),
        }
      : null,
  }
}

import { useState, type ReactNode } from "react"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { Modal } from "../parts/Modal"
import { useSponsoredAllowance } from "@obsidion/wallet-features/flows/allowance/useSponsoredAllowance"
import type { SipaCapacityKey } from "@obsidion/front-core"
import { useSession } from "../../session/session"
import { AboutLimitsContent, type LimitsDetails } from "./AboutLimitsContent"
import { sourceFromSipaKey } from "@obsidion/wallet-features/limits/capacitySources"
import type { CapacitySource } from "@obsidion/wallet-features/limits/capacitySources"
import { useAboutLimitsCapacity } from "@obsidion/wallet-features/flows/limits/useAboutLimitsCapacity"
import {
  productLimitFacts,
  sponsorshipFacts,
} from "@obsidion/wallet-features/limits/aboutLimitsFacts"
import type {
  AboutLimitsFacts,
  AboutLimitsFormat,
  LimitsTopic,
  SponsorshipFacts,
} from "@obsidion/wallet-features/limits/aboutLimitsView"
import { InfoButton } from "../parts/InfoButton/InfoButton"
import { ABOUT_THIS_WAIT, SHEET_TITLE } from "@obsidion/wallet-features/limits/limitsCopy"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { useInvest } from "@obsidion/wallet-features/flows/invest/useInvest"
import { selectAssetLimits } from "@obsidion/wallet-features/flows/invest/investView"

/** The About limits sheet, drawn from the facts it is given. */
export function AboutLimitsSheet({
  facts,
  topic,
  details,
  onClose,
  onRetryCapacity,
  onRetrySponsorship,
  format,
  showCapacity,
}: {
  facts: AboutLimitsFacts
  /** The section to open first; without one, every section is expanded. */
  topic?: LimitsTopic
  /** The calling surface's own lines, by section. */
  details?: LimitsDetails
  onClose: () => void
  onRetryCapacity?: () => void
  onRetrySponsorship?: () => void
  format?: AboutLimitsFormat
  showCapacity?: boolean
}) {
  return (
    <Modal title={SHEET_TITLE} onClose={onClose}>
      <div data-testid="about-limits-sheet">
        <AboutLimitsContent
          facts={facts}
          topic={topic}
          details={details}
          onRetryCapacity={onRetryCapacity}
          onRetrySponsorship={onRetrySponsorship}
          format={format}
          showCapacity={showCapacity}
        />
      </div>
    </Modal>
  )
}

interface WalletSheetProps {
  onClose: () => void
  topic?: LimitsTopic
  details?: LimitsDetails
  /** `false` leaves the capacity section out, for Settings, where no deposit is in view. */
  capacity?: CapacitySource | false
  /** The token the bucket is metered in; defaults to the deployment's settlement token. */
  settlementSymbol?: string
}

/** The product policy and the bucket `capacity` names. */
function PolicyAndCapacitySheet({
  onClose,
  topic,
  details,
  capacity = { kind: "active" },
  settlementSymbol,
  sponsorship,
  onRetrySponsorship,
}: WalletSheetProps & { sponsorship: SponsorshipFacts; onRetrySponsorship?: () => void }) {
  const session = useSession()
  const depositTokens = useDepositTokens(session)
  const invest = useInvest(session)
  const symbol = settlementSymbol ?? depositTokens?.settlement.symbol ?? WALLET_TOKEN_SYMBOL
  // An unresolved source reads no store.
  const shared = useAboutLimitsCapacity(useSession(), capacity || { kind: "unresolved" }, symbol)
  const facts: AboutLimitsFacts = {
    product: productLimitFacts(selectAssetLimits(invest, session.page.config.investCopy)),
    capacity: capacity ? shared.facts : undefined,
    sponsorship,
  }
  return (
    <AboutLimitsSheet
      facts={facts}
      topic={topic}
      details={details}
      onClose={onClose}
      onRetryCapacity={shared.retry}
      onRetrySponsorship={onRetrySponsorship}
      showCapacity={capacity !== false}
    />
  )
}

/** Adds the signed-in account's allowance, which needs the account context. */
function AccountAboutLimitsSheet(props: WalletSheetProps) {
  const { snapshot, refresh } = useSponsoredAllowance(useSession())
  return (
    <PolicyAndCapacitySheet
      {...props}
      sponsorship={sponsorshipFacts(snapshot)}
      onRetrySponsorship={refresh}
    />
  )
}

/**
 * The About limits sheet for a wallet surface. `account` is false where no account context exists,
 * such as the request page a visitor pays from; the allowance section then says it needs an account.
 */
export function WalletAboutLimitsSheet({
  account = true,
  ...props
}: WalletSheetProps & { account?: boolean }) {
  return account ? (
    <AccountAboutLimitsSheet {...props} />
  ) : (
    <PolicyAndCapacitySheet {...props} sponsorship={{ state: "no-account" }} />
  )
}

/** The info button beside a recorded deposit's processing reason, on that deposit's own bucket. */
export function PendingLimitsLink({
  sipaAddress,
  capacityKey,
  settlementSymbol,
  detail,
}: {
  sipaAddress: string
  capacityKey: SipaCapacityKey | undefined
  settlementSymbol?: string
  detail?: ReactNode
}) {
  const session = useSession()
  const capacity = sourceFromSipaKey(
    capacityKey,
    () => void session.sipaProcessingObserver?.retry(sipaAddress),
  )
  return (
    <LimitsInfoButton
      topic="capacity"
      label={ABOUT_THIS_WAIT}
      capacity={capacity}
      settlementSymbol={settlementSymbol}
      details={{ capacity: detail }}
    />
  )
}

/** An info button beside a limit or reason; opens the sheet on `topic` for this context's bucket. */
export function LimitsInfoButton({
  topic,
  label,
  details,
  capacity,
  settlementSymbol,
  account,
}: {
  topic: LimitsTopic
  /** The button's accessible name. */
  label: string
  details?: LimitsDetails
  capacity: CapacitySource
  settlementSymbol?: string
  account?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <InfoButton label={label} onClick={() => setOpen(true)} />
      {open && (
        <WalletAboutLimitsSheet
          topic={topic}
          details={details}
          capacity={capacity}
          settlementSymbol={settlementSymbol}
          account={account}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

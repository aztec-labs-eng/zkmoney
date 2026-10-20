import { useEffect, useState } from "react"
import { Modal } from "../../ui/Modal"
import { useSponsoredAllowance } from "../allowance/useSponsoredAllowance"
import { AboutLimitsContent, type LimitsDetails } from "./AboutLimitsContent"
import { productLimitFacts, sponsorshipFacts } from "./aboutLimitsFacts"
import type { AboutLimitsFacts, LimitsTopic, SponsorshipFacts } from "./aboutLimitsView"
import { InfoButton } from "./InfoButton"
import { SHEET_TITLE } from "./limitsCopy"

/** The About limits sheet, drawn from the facts it is given. */
export function AboutLimitsSheet({
  facts,
  topic,
  details,
  onClose,
  onRetrySponsorship,
}: {
  facts: AboutLimitsFacts
  /** The section to open first; without one, every section is expanded. */
  topic?: LimitsTopic
  /** The calling surface's own lines, by section. */
  details?: LimitsDetails
  onClose: () => void
  onRetrySponsorship?: () => void
}) {
  return (
    <Modal title={SHEET_TITLE} onClose={onClose}>
      <div data-testid="about-limits-sheet">
        <AboutLimitsContent
          facts={facts}
          topic={topic}
          details={details}
          onRetrySponsorship={onRetrySponsorship}
        />
      </div>
    </Modal>
  )
}

interface WalletSheetProps {
  onClose: () => void
  topic?: LimitsTopic
  details?: LimitsDetails
}

function PolicySheet({
  sponsorship,
  onRetrySponsorship,
  ...props
}: WalletSheetProps & { sponsorship: SponsorshipFacts; onRetrySponsorship?: () => void }) {
  return (
    <AboutLimitsSheet
      {...props}
      facts={{ product: productLimitFacts(), sponsorship }}
      onRetrySponsorship={onRetrySponsorship}
    />
  )
}

/** Adds the signed-in account's allowance, which needs the account context. */
function AccountAboutLimitsSheet(props: WalletSheetProps) {
  const { snapshot, refresh } = useSponsoredAllowance()
  useEffect(() => {
    // Uses change with every sponsored batch, so opening the sheet reads again.
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per opening
  }, [])
  return (
    <PolicySheet {...props} sponsorship={sponsorshipFacts(snapshot)} onRetrySponsorship={refresh} />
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
    <PolicySheet {...props} sponsorship={{ state: "no-account" }} />
  )
}

/** An info button beside a limit; opens the sheet on `topic`. */
export function LimitsInfoButton({
  topic,
  label,
  details,
  account,
}: {
  topic: LimitsTopic
  /** The button's accessible name. */
  label: string
  details?: LimitsDetails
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
          account={account}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

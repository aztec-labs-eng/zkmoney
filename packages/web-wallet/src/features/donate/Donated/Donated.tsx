/** The donation sent: what went to whom, and the link to share on. */
import type { DonationLink } from "@obsidion/sdk"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { shortDonationUrl } from "@obsidion/wallet-features/flows/shortLinks"
import { usdWhole } from "@obsidion/wallet-features/format"
import { donationCardOrigin } from "../../../config/features"
import { fmt } from "../../../lib/fmt"
import { BrandLockup } from "../../../ui/BrandLockup"
import { usdAtomic } from "../../../ui/format"
import { useLinkSharing } from "../../../ui/hooks"
import shared from "../donate.copy"
import common from "../donate.module.css"
import copy from "./Donated.copy"
import styles from "./Donated.module.css"

export function Donated({
  link,
  seed,
  donated,
  decimals,
  onDone,
}: {
  link: DonationLink
  seed: Uint8Array
  donated: bigint
  decimals: number
  onDone: () => void
}) {
  const { title } = link
  const amount = usdWhole(donated, decimals)
  const { copied, share } = useLinkSharing(
    shortDonationUrl(donationCardOrigin, seed),
    fmt(shared.donateTo, { title }),
  )
  return (
    <div className={common.page}>
      <div className={common.column} data-testid="donate-done">
        <header className={common.top}>
          <BrandLockup />
        </header>
        <section className={common.status}>
          <span className={styles.check}>
            <Icon name="checkmark" size={40} />
          </span>
          <h1 className={styles.doneTitle}>{fmt(copy.title, { amount, title })}</h1>
          <p className={common.body}>{fmt(copy.body, { title })}</p>
        </section>
        <div className={styles.spacer} />
        <div className={styles.receipt}>
          <span className={common.badgeSmall}>
            <Icon name="shield-check" size={22} />
          </span>
          <span className={styles.receiptText}>
            <strong>{fmt(copy.row, { title })}</strong>
            <small>{copy.rowWhen}</small>
          </span>
          <span className={styles.receiptAmount}>
            {fmt(copy.spent, { amount: usdAtomic(donated, decimals) })}
          </span>
        </div>
        <div className={common.pair}>
          <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={onDone} />
          <PrimaryGradientButton
            title={copied ? copy.copied : copy.share}
            onClick={() => void share()}
          />
        </div>
      </div>
    </div>
  )
}

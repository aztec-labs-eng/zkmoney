/** One of the account's donation links: its URL to copy, and how its publishing stands. */
import { CopyableLinkRow, PrimaryGradientButton } from "@obsidion/web-ds"
import type { DonationLinkRow as Row } from "@obsidion/wallet-features/flows/donate/donationLinkCreation"
import { useLinkSharing } from "../../../ui/hooks"
import copy from "./DonationLinkRow.copy"
import styles from "./DonationLinkRow.module.css"

export function DonationLinkRow({ row, onPublish }: { row: Row; onPublish: () => void }) {
  const { copied, copy: copyUrl } = useLinkSharing(row.url, row.title)
  return (
    <div className={styles.row} data-testid="donation-link" data-status={row.status}>
      <div className={styles.head}>
        <span className={styles.title}>{row.title}</span>
        <span className={styles.status}>{copy[row.status]}</span>
      </div>
      <CopyableLinkRow url={row.url} copied={copied} onCopy={() => void copyUrl()} />
      {row.status === "unpublished" && (
        <PrimaryGradientButton
          title={copy.publishAgain}
          buttonStyle="secondary"
          onClick={onPublish}
        />
      )}
    </div>
  )
}

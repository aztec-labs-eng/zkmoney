/**
 * A `/d?to=…&title=…`'s donation and the withdrawal token's decimals, read before its page shows: a
 * notice for a query that names no donation, the boot splash until the decimals are read.
 */
import type { ReactNode } from "react"
import { useSearchParams } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { donationFromQuery, type DonationLink } from "@obsidion/sdk"
import { donationDecimals } from "@obsidion/wallet-features/donate/donationAmounts"
import { useSession } from "../../../session/session"
import { BootSplash } from "../../../ui/PxeBoot"
import copy from "./DonationLookup.copy"
import styles from "./DonationLookup.module.css"

export function DonationLookup({
  link,
  children,
}: {
  /** A dev mock's donation; the route's query otherwise. */
  link?: DonationLink
  children: (found: { link: DonationLink; decimals: number }) => ReactNode
}) {
  const { page } = useSession()
  const [search] = useSearchParams()
  const found = link ?? donationFromQuery(search)
  const decimals = donationDecimals(useStore(page.chain.oxideTuple))
  if (!found)
    return (
      <div className="ww-flow" data-testid="donate-unreadable">
        <p className={styles.unreadable}>{copy.unreadable}</p>
      </div>
    )
  if (decimals === undefined) return <BootSplash />
  return children({ link: found, decimals })
}

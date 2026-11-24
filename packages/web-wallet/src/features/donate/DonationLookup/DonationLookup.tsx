/**
 * A `/d/<code>`'s donation and the withdrawal token's decimals, read before its page shows: the
 * boot splash until the link's announce tx lands, a notice for a code that names no donation.
 */
import type { ReactNode } from "react"
import { useParams } from "react-router-dom"
import { bytesToHex } from "viem"
import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { decodeLinkFragment, LinkKind, type DonationLink } from "@obsidion/sdk"
import { donationDecimals } from "@obsidion/wallet-features/donate/donationAmounts"
import { useSession } from "../../../session/session"
import { BootSplash } from "../../../ui/PxeBoot"
import copy from "./DonationLookup.copy"
import styles from "./DonationLookup.module.css"

export function DonationLookup({
  code,
  children,
}: {
  /** A dev mock's code; the route's `:code` otherwise. */
  code?: string
  children: (found: { link: DonationLink; seed: Uint8Array; decimals: number }) => ReactNode
}) {
  const { page } = useSession()
  const route = useParams().code
  const decoded = decodeLinkFragment(code ?? route ?? "")
  const seed = decoded?.kind === LinkKind.Donation ? decoded.seed : undefined
  const link = useStore(seed ? page.donationLink(bytesToHex(seed)) : UNREAD)
  const decimals = donationDecimals(useStore(page.chain.oxideTuple))
  if (!seed)
    return (
      <div className="ww-flow" data-testid="donate-unreadable">
        <p className={styles.unreadable}>{copy.unreadable}</p>
      </div>
    )
  if (link.status !== "ready" || !link.value || decimals === undefined) return <BootSplash />
  return children({ link: link.value, seed, decimals })
}

/** The top of a donate page: the link's title and what it has raised. */
import { useStore } from "@obsidion/front-core/react"
import type { DonationLink } from "@obsidion/sdk"
import { Icon } from "@obsidion/web-ds"
import { usdWhole } from "@obsidion/wallet-features/format"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import shared from "../donate.copy"
import common from "../donate.module.css"
import copy from "./DonateHero.copy"
import styles from "./DonateHero.module.css"

export function DonateHero({ link, decimals }: { link: DonationLink; decimals: number }) {
  const { page } = useSession()
  const total = useStore(page.donationTotal(link.recipient))
  const count = total.status === "ready" ? total.value.count : undefined
  return (
    <section className={styles.hero}>
      <span className={common.badge}>
        <Icon name="shield-check" size={36} />
      </span>
      <span className={common.heroTitle}>{fmt(shared.donateTo, { title: link.title })}</span>
      {total.status === "failed" ? (
        <span className={styles.heroSub}>{copy.totalUnavailable}</span>
      ) : (
        <>
          <span className={common.total} data-loading={total.status !== "ready" || undefined}>
            {total.status === "ready" ? usdWhole(total.value.total, decimals) : copy.zero}
          </span>
          <span className={styles.heroSub}>{copy.raised}</span>
          {count !== undefined && count > 0 && (
            <span className={styles.count}>
              {count === 1
                ? copy.count.one
                : fmt(copy.count.many, { count: count.toLocaleString("en-US") })}
            </span>
          )}
        </>
      )}
    </section>
  )
}

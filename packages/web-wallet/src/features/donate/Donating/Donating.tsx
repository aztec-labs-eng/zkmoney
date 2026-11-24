/** The donation on its way: its stage as a bar, while the tab must stay open. */
import type { DonationLink } from "@obsidion/sdk"
import { Icon } from "@obsidion/web-ds"
import type { WithdrawStage } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { fmt } from "../../../lib/fmt"
import { BrandLockup } from "../../../ui/BrandLockup"
import common from "../donate.module.css"
import copy from "./Donating.copy"
import styles from "./Donating.module.css"

const STAGE_PROGRESS: Record<WithdrawStage, number> = {
  building: 0.2,
  proving: 0.6,
  submitting: 0.9,
}

export function Donating({
  link,
  amount,
  stage,
}: {
  link: DonationLink
  /** The donation, as shown. */
  amount: string | undefined
  stage: WithdrawStage
}) {
  return (
    <div className={common.page}>
      <div className={common.column} data-testid="donate-sending">
        <header className={common.top}>
          <BrandLockup />
        </header>
        <section className={common.status}>
          <span className={common.badge}>
            <Icon name="shield-check" size={36} />
          </span>
          <span className={common.heroTitle}>{fmt(copy.title, { title: link.title })}</span>
          {amount !== undefined && <span className={common.total}>{amount}</span>}
          <p className={common.body}>{copy.body}</p>
        </section>
        <div className={styles.progressCard}>
          <div
            className={styles.track}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(STAGE_PROGRESS[stage] * 100)}
          >
            <span style={{ width: `${STAGE_PROGRESS[stage] * 100}%` }} />
          </div>
          <p>{copy.keepOpen}</p>
        </div>
      </div>
    </div>
  )
}

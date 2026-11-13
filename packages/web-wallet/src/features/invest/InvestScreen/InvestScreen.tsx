import { ComingSoonCard, PageHeader } from "@obsidion/web-ds"
import copy from "./InvestScreen.copy"
import styles from "./InvestScreen.module.css"

/** Invest until it ships: what it will do, with no way in yet. */
export function InvestScreen() {
  return (
    <div className={styles.page} data-testid="invest">
      <PageHeader title={copy.title} />
      <ComingSoonCard icon="coins-line" title={copy.comingSoon} body={copy.body} />
    </div>
  )
}

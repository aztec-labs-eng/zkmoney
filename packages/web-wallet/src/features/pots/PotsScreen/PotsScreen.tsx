import { ComingSoonCard, PageHeader } from "@obsidion/web-ds"
import copy from "./PotsScreen.copy"
import styles from "./PotsScreen.module.css"

/** Pots until it ships: what it will do, with no way in yet. */
export function PotsScreen() {
  return (
    <div className={styles.page} data-testid="pots">
      <PageHeader title={copy.title} />
      <ComingSoonCard icon="safe-line" title={copy.comingSoon} body={copy.body} />
    </div>
  )
}

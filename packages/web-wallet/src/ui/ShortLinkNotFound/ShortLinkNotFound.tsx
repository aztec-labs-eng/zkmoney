import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "./ShortLinkNotFound.copy"
import styles from "./ShortLinkNotFound.module.css"

/** A short link whose lookup gave up before its announcing tx was found, and a way to look again. */
export function ShortLinkNotFound({ onRetry }: { onRetry: () => void }) {
  return (
    <Card className={styles.card}>
      <div className={styles.body} data-testid="short-link-not-found">
        <p className={styles.message}>{copy.notFound}</p>
        <PrimaryGradientButton title={copy.tryAgain} onClick={onRetry} testId="short-link-retry" />
      </div>
    </Card>
  )
}

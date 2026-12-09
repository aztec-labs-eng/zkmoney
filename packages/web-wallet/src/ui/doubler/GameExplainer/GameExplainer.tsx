/** How a game works, by its kind: shown before the game is read, and under its pot after. */
import type { DoublerConfig } from "@obsidion/sdk"
import copy from "./GameExplainer.copy"
import styles from "./GameExplainer.module.css"

export function GameExplainer({ variant }: { variant: DoublerConfig["variant"] }) {
  return (
    <section className={styles.section} data-testid="doubler-explainer">
      <span className={styles.title}>{copy.title}</span>
      <ul className={styles.list}>
        {copy[variant].map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  )
}

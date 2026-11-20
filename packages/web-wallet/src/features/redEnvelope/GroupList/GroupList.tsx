/** The shares opened so far, in the order they settled: amounts only, never names, the best luck marked. */
import type { RedEnvelopeView } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { envelopeAmount, groupShares, openedCount } from "../redEnvelope"
import copy from "./GroupList.copy"
import styles from "./GroupList.module.css"

export function GroupList({ view }: { view: RedEnvelopeView }) {
  const shares = groupShares(view)
  const { config, state } = view
  return (
    <section className={styles.section} data-testid="envelope-group">
      <div className={styles.head}>
        <span>
          {fmt(copy.opened, { opened: String(openedCount(view)), shares: String(config.shares) })}
        </span>
        <span>
          {fmt(copy.taken, {
            taken: envelopeAmount(config.total - state.remaining - state.refunded),
            total: envelopeAmount(config.total),
          })}
        </span>
      </div>
      {shares.length === 0 ? (
        <p className={styles.empty}>{copy.none}</p>
      ) : (
        <ol className={styles.rows}>
          {shares.map((share, i) => (
            <li
              key={share.seq}
              className={[
                styles.row,
                share.mine ? styles.mine : "",
                share.best ? styles.best : "",
              ].join(" ")}
              data-testid={share.best ? "envelope-group-best" : undefined}
            >
              <span className={styles.place}>{i + 1}</span>
              <span className={styles.who}>
                {share.mine ? copy.you : fmt(copy.share, { n: String(i + 1) })}
                {share.best && <span className={styles.luck}>{copy.bestLuck}</span>}
              </span>
              <span className={styles.amount}>{envelopeAmount(share.amount)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

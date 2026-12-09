/** The game's settled flips, newest first, read off its notes: anyone holding the link sees them. */
import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { ListRow, PrimaryGradientButton, StatusBadge } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { doublerAmount } from "../doubler"
import sides from "../doubler.copy"
import { DoublerCoin } from "../DoublerCoin/DoublerCoin"
import copy from "./HistorySection.copy"
import styles from "./HistorySection.module.css"

/** The flips shown before "show more". */
const SHOWN = 3

export function HistorySection({
  fragment,
  flips,
  variant,
}: {
  /** The full link's fragment. */
  fragment: string
  /** The game's settled flip count: a new one reads the history again. */
  flips: bigint
  variant: "classic" | "pot"
}) {
  const session = useSession()
  const read = useStore(session.doubler.history(fragment, flips.toString()))
  const [all, setAll] = useState(false)
  if (read.status !== "ready" || read.value.length === 0) return null
  const past = read.value
  const shown = all ? past : past.slice(0, SHOWN)
  return (
    <section className={styles.section} data-testid="doubler-history">
      <span className={styles.title}>{copy.title}</span>
      <div className={styles.rows}>
        {shown.map((f) => {
          const side = f.heads ? sides.heads : sides.tails
          const n = (f.flip + 1n).toString()
          return (
            <ListRow
              key={n}
              leading={<DoublerCoin heads={f.heads} size={32} />}
              title={fmt(f.mine ? copy.flipMine : copy.flip, { n })}
              subtitle={
                f.won && variant === "pot"
                  ? fmt(copy.wonPotLine, {
                      side,
                      stake: doublerAmount(f.stake),
                      pot: doublerAmount(f.potAfter),
                    })
                  : f.won
                  ? fmt(copy.wonLine, {
                      side,
                      stake: doublerAmount(f.stake),
                      payout: doublerAmount(f.payout),
                    })
                  : fmt(copy.lostLine, {
                      side,
                      stake: doublerAmount(f.stake),
                      pot: doublerAmount(f.potAfter),
                    })
              }
              trailing={
                <StatusBadge
                  label={f.won ? copy.won : copy.lost}
                  badgeStyle={f.won ? "paid" : "failed"}
                />
              }
            />
          )
        })}
      </div>
      {!all && past.length > SHOWN && (
        <PrimaryGradientButton
          title={fmt(copy.showMore, { count: String(past.length - SHOWN) })}
          buttonStyle="secondary"
          onClick={() => setAll(true)}
          testId="doubler-history-more"
        />
      )}
    </section>
  )
}

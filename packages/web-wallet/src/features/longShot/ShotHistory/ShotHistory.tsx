/** The game's settled shots, newest first, read off its notes: anyone holding the link sees them. */
import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { multipleOf } from "@obsidion/sdk"
import { ListRow, PrimaryGradientButton, StatusBadge } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { multipleFigure } from "../../../ui/format"
import { longShotAmount } from "../longShot"
import { ShotDial } from "../ShotDial/ShotDial"
import copy from "./ShotHistory.copy"
import styles from "./ShotHistory.module.css"

/** The shots shown before "show more". */
const SHOWN = 3

export function ShotHistory({
  fragment,
  bets,
}: {
  /** The full link's fragment. */
  fragment: string
  /** The game's settled bet count: a new one reads the history again. */
  bets: bigint
}) {
  const session = useSession()
  const read = useStore(session.longShot.history(fragment, bets.toString()))
  const [all, setAll] = useState(false)
  if (read.status !== "ready" || read.value.length === 0) return null
  const past = read.value
  const shown = all ? past : past.slice(0, SHOWN)
  return (
    <section className={styles.section} data-testid="longshot-history">
      <span className={styles.title}>{copy.title}</span>
      <div className={styles.rows}>
        {shown.map((b) => {
          const n = (b.bet + 1n).toString()
          const multiple = multipleOf(b.prize, b.stake)
          const terms = { multiple: multipleFigure(multiple), stake: longShotAmount(b.stake) }
          return (
            <ListRow
              key={n}
              leading={<ShotDial chance={1 / multiple} size={32} />}
              title={fmt(b.mine ? copy.shotMine : copy.shot, { n })}
              subtitle={
                b.won
                  ? fmt(copy.wonLine, { ...terms, payout: longShotAmount(b.payout) })
                  : fmt(copy.lostLine, { ...terms, pot: longShotAmount(b.potAfter) })
              }
              trailing={
                <StatusBadge
                  label={b.won ? copy.won : copy.lost}
                  badgeStyle={b.won ? "paid" : "failed"}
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
          testId="longshot-history-more"
        />
      )}
    </section>
  )
}

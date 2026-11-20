/** The game's grabs, newest first, read off its notes: anyone holding the link sees them, and only their own as theirs. */
import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { ListRow, PrimaryGradientButton, StatusBadge } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { doublerAmount } from "../../doubler/doubler"
import styles from "../../doubler/HistorySection/HistorySection.module.css"
import { PotatoIcon } from "../PotatoIcon/PotatoIcon"
import screen from "../HotPotatoScreen/HotPotatoScreen.copy"

const copy = screen.history

/** The grabs shown before "show more". */
const SHOWN = 4

export function GrabHistory({
  fragment,
  grabs,
  over,
}: {
  /** The full link's fragment. */
  fragment: string
  /** The game's grab count: a new grab reads the history again. */
  grabs: bigint
  over: boolean
}) {
  const session = useSession()
  const read = useStore(session.hotPotato.history(fragment, `${grabs}:${over}`))
  const [all, setAll] = useState(false)
  if (read.status !== "ready" || read.value.length === 0) return null
  const past = read.value
  const shown = all ? past : past.slice(0, SHOWN)
  const last = grabs - 1n
  return (
    <section className={styles.section} data-testid="hot-potato-history">
      <span className={styles.title}>{copy.title}</span>
      <div className={styles.rows}>
        {shown.map((g) => {
          const n = (g.grab + 1n).toString()
          return (
            <ListRow
              key={n}
              leading={<PotatoIcon size={32} />}
              title={fmt(g.mine ? copy.grabMine : copy.grab, { n })}
              subtitle={fmt(copy.paid, { amount: doublerAmount(g.paid) })}
              trailing={
                g.grab === last ? (
                  <StatusBadge
                    label={over ? copy.winner : copy.holder}
                    badgeStyle={over ? "paid" : "pending"}
                  />
                ) : undefined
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
          testId="hot-potato-history-more"
        />
      )}
    </section>
  )
}

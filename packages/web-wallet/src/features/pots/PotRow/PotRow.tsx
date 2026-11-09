import { useNavigate } from "react-router-dom"
import { approvedBy, potReady, type PotRecord, type PotSummary } from "@obsidion/front-core"
import type { PotState } from "@obsidion/sdk"
import { GradientInitialAvatar, Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { usdAtomic } from "../../../ui/format"
import { potDate, potPath } from "../potView"
import { useDecimals, usePot } from "../usePot"
import shared from "../pots.module.css"
import copy from "./PotRow.copy"
import styles from "./PotRow.module.css"

/** What a row says about its pot, and whether it waits on this account. */
function line(state: PotState, summary: PotSummary, me: string): [string, boolean] {
  const { threshold } = state.config
  if (summary.phase !== "open") return [summary.refund ? copy.refund : copy.ended, !!summary.refund]
  if (summary.me && summary.pending.some((p) => !approvedBy(p, me))) return [copy.approve, true]
  if (summary.pending.some((p) => potReady(p, threshold))) return [copy.ready, true]
  return [
    fmt(copy.members, {
      joined: state.members.length,
      members: state.config.maxMembers,
      date: potDate(state.config.expiresAt),
    }),
    false,
  ]
}

export function PotRow({ record }: { record: PotRecord }) {
  const navigate = useNavigate()
  const decimals = useDecimals()
  const { read, summary, me } = usePot(record)
  const [text, attention] =
    read.status === "ready" && summary && me
      ? line(read.value, summary, me)
      : [read.status === "failed" ? copy.notOpen : copy.reading, false]

  return (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ${shared.card} ${styles.row}`}
      onClick={() => navigate(potPath(record.address))}
      data-testid="pot-row"
    >
      <GradientInitialAvatar name={record.name} size={40} />
      <span className={shared.rowMain}>
        <span className={shared.rowTitle}>{record.name}</span>
        <span className={`${shared.rowSub}${attention ? ` ${styles.attention}` : ""}`}>{text}</span>
      </span>
      {summary && <span className={shared.rowAmount}>{usdAtomic(summary.balance, decimals)}</span>}
      <Icon name="chevron-right" size={16} className={styles.chevron} />
    </button>
  )
}

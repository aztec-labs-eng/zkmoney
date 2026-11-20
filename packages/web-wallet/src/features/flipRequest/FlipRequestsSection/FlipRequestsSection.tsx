/**
 * Games' row for double or nothing on a request: start one, and the flip requests this account opened, each with how
 * it stands, each opening its flip.
 */
import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  flipRequestRows,
  formatDateLabel,
  NO_FLIP_REQUESTS,
  type FlipRequestRow,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { Icon, RowChevron, SettingsRow, Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { doublerAmount } from "../../doubler/doubler"
import copy from "./FlipRequestsSection.copy"
import styles from "./FlipRequestsSection.module.css"

export function FlipRequestsSection() {
  const navigate = useNavigate()
  const session = useSession()
  const records = useStore(session.flipRequests?.view ?? NO_FLIP_REQUESTS)
  const operations = useStore(session.operations.view)
  const classId = useStore(session.flipRequest.classId())

  const rows = classId.status === "ready" ? flipRequestRows(records, operations, classId.value) : []
  let list: ReactNode
  if (classId.status === "failed")
    list = <p className={styles.status}>{errorMessage(classId.error)}</p>
  else if (classId.status === "pending" || !records.loaded)
    list = (
      <div className={styles.status}>
        <Spinner size={20} />
      </div>
    )
  else if (rows.length === 0)
    list = (
      <p className={styles.status} data-testid="flip-requests-empty">
        {copy.empty}
      </p>
    )
  else list = rows.map((row) => <FlipRequestListRow key={row.record.requestId} row={row} />)

  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-send-option"
        onClick={() => navigate("/flip-request/new")}
        data-testid="games-flip-request"
      >
        <span className={styles.optionBody}>
          <span className="ww-send-option__icon">
            <Icon name="arrow-down" size={24} color="#fff" />
          </span>
          <span className="ww-send-option__text">
            <span>{copy.start}</span>
            <span>{copy.startLine}</span>
          </span>
        </span>
        <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
      </button>
      <section className={styles.section} data-testid="flip-requests-yours">
        <span className="ww-contacts__label">{copy.yours}</span>
        {list}
      </section>
    </>
  )
}

function FlipRequestListRow({ row }: { row: FlipRequestRow }) {
  const { record, current, opening } = row
  const navigate = useNavigate()
  const label = fmt(copy.request, {
    amount: doublerAmount(BigInt(record.amountAtomic)),
    date: formatDateLabel(record.createdAt),
  })
  if (!current) return <SettingsRow label={label} description={copy.older} disabled />
  return (
    <SettingsRow
      label={label}
      description={opening ? copy.opening : <FlipRequestStatus fragment={record.fragment} />}
      onClick={() => navigate(`/flip-request#${record.fragment}`)}
      trailing={<RowChevron />}
    />
  )
}

/** Where a request stands: paid as asked, waiting, in the air, or how its flip landed. */
function FlipRequestStatus({ fragment }: { fragment: string }) {
  const session = useSession()
  const read = useStore(session.flipRequest.snapshot(fragment))
  if (read.status !== "ready") return <>{read.status === "failed" ? copy.unread : copy.reading}</>
  const { status, stake } = read.value
  const double = doublerAmount(stake)
  switch (status) {
    case "unopened":
      return <>{copy.opening}</>
    case "open":
      return <>{copy.open}</>
    case "pending":
      return <>{copy.pending}</>
    case "heads":
      return <>{fmt(copy.heads, { double })}</>
    case "tails":
      return <>{copy.tails}</>
  }
}

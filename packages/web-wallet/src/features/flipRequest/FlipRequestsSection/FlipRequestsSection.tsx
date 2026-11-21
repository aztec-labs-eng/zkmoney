/**
 * Games' rows for double or nothing on a request: the start row, and the flip requests this account opened as rows of
 * the tab's one list, each with how it stands, each opening its flip.
 */
import { useNavigate } from "react-router-dom"
import { flipRequestRows, formatDateLabel, NO_FLIP_REQUESTS } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { doublerAmount } from "../../doubler/doubler"
import copy from "./FlipRequestsSection.copy"
import styles from "./FlipRequestsSection.module.css"

export function FlipRequestStart() {
  const navigate = useNavigate()
  return (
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
  )
}

/** The flip requests this account opened, as rows of the Games tab's list. */
export function useFlipRequestRows() {
  const navigate = useNavigate()
  const session = useSession()
  const records = useStore(session.flipRequests?.view ?? NO_FLIP_REQUESTS)
  const operations = useStore(session.operations.view)
  const classId = useStore(session.flipRequest.classId())
  const rows =
    classId.status === "ready"
      ? flipRequestRows(records, operations, classId.value).map(({ record, current, opening }) => ({
          key: record.requestId,
          createdAt: record.createdAt,
          label: fmt(copy.request, {
            amount: doublerAmount(BigInt(record.amountAtomic)),
            date: formatDateLabel(record.createdAt),
          }),
          description: !current ? (
            copy.older
          ) : opening ? (
            copy.opening
          ) : (
            <FlipRequestStatus fragment={record.fragment} />
          ),
          current,
          onOpen: () => navigate(`/flip-request#${record.fragment}`),
        }))
      : []
  return {
    rows,
    pending: classId.status === "pending" || !records.loaded,
    error: classId.status === "failed" ? classId.error : undefined,
  }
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

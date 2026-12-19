import { SectionHeader, PillButton } from "@obsidion/web-ds"
import type { CardApplications, CardDisputes, QueryState } from "@obsidion/front-core"
import {
  cardCopy,
  cardUI,
  cardApplicationStatuses,
  cardDisputeStatuses,
} from "@obsidion/wallet-features/card/card.copy"
import styles from "./CardRecords.module.css"

type Record = CardApplications[number] | CardDisputes[number]
export function CardRecords(props: {
  kind: "application" | "dispute"
  records?: QueryState<Record[]>
  connected: boolean
  refresh(): void
}) {
  const { records, kind } = props
  const labels = kind === "application" ? cardApplicationStatuses : cardDisputeStatuses
  return (
    <section
      className={styles.records}
      aria-label={kind === "application" ? cardCopy.applications : cardCopy.disputes}
    >
      <SectionHeader
        title={kind === "application" ? cardCopy.applications : cardCopy.disputes}
        accessory={
          props.connected && (
            <PillButton
              label={cardCopy.refreshRecords}
              icon="refresh"
              disabled={records?.refreshing}
              onClick={props.refresh}
            />
          )
        }
      />
      {records?.status === "pending" && props.connected && (
        <p role="status">{cardCopy.recordsLoading}</p>
      )}
      {records?.error !== undefined && <p role="alert">{cardCopy.recordsUnavailable}</p>}
      {records?.status === "ready" && (
        <>
          {(records.error !== undefined || records.refreshing) && <p>{cardCopy.recordsStale}</p>}
          {records.value.length === 0 && (
            <p>{kind === "application" ? cardCopy.noApplications : cardCopy.noDisputes}</p>
          )}
          {records.value.map((record) => (
            <article className={styles.record} key={record.id} data-record-id={record.id}>
              <h4>
                {Object.hasOwn(labels, record.status)
                  ? labels[record.status]
                  : cardCopy.lifecycleUnknown}
              </h4>
              <dl className={styles.details}>
                <dt>{cardCopy.reference}</dt>
                <dd>{record.id}</dd>
                <dt>{cardCopy.updated}</dt>
                <dd>
                  <time dateTime={record.updated_at}>{record.updated_at.slice(0, 10)}</time>
                </dd>
                {"transaction_id" in record && (
                  <>
                    <dt>{cardUI.transaction}</dt>
                    <dd>{record.transaction_id}</dd>
                  </>
                )}
              </dl>
              {kind === "application" && record.status === "correction" && (
                <p>{cardCopy.correctionUnavailable}</p>
              )}
              {kind === "application" && record.status === "approved" && (
                <p>{cardCopy.applicationApproved}</p>
              )}
              {kind === "dispute" && record.status === "requested" && (
                <p>{cardCopy.reportAccepted}</p>
              )}
            </article>
          ))}
        </>
      )}
    </section>
  )
}

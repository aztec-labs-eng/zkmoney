import { useState } from "react"
import { methodsFor, useStore, type PayDetailsRef } from "@obsidion/front-core"
import { GlassCircleButton, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { useSession } from "../../../session/session"
import { writeClipboard } from "../../../ui/hooks"
import { fmt } from "../../../lib/fmt"
import { payMethodRow, type PayMethodRow } from "../payMethodRow"
import { PayMethodMark } from "../PayMethodMark/PayMethodMark"
import copy from "./PayDirectly.copy"
import styles from "./PayDirectly.module.css"

/**
 * The requester's ways to get paid outside zk.money that the request names, read from their
 * pay-details record. Shows nothing while it loads, when it can't be read, or when the requester has
 * since removed every one. `onPaidAnotherWay` offers telling the requester it was paid one of them.
 */
export function PayDirectly({
  tag,
  reference,
  onPaidAnotherWay,
}: {
  tag: string
  reference: PayDetailsRef
  onPaidAnotherWay?: () => void
}) {
  const { page } = useSession()
  const rows = useStore(page.payDetails(reference.seed), (state) =>
    state.status === "ready" && state.value
      ? methodsFor(state.value, reference.methods).map(payMethodRow)
      : [],
  )
  if (rows.length === 0) return null
  return (
    <section className={styles.section} data-testid="pay-directly">
      <div className={styles.header}>
        <h2 className={styles.title}>{fmt(copy.title, { tag })}</h2>
        <span className={styles.then}>{copy.then}</span>
      </div>
      <ul className={styles.list}>
        {rows.map((row) => (
          <MethodRow key={row.id} row={row} />
        ))}
      </ul>
      {onPaidAnotherWay && (
        <PrimaryGradientButton
          title={copy.paidAnotherWay}
          buttonStyle="secondary"
          onClick={onPaidAnotherWay}
        />
      )}
    </section>
  )
}

function MethodRow({ row }: { row: PayMethodRow }) {
  const [copied, setCopied] = useState(false)
  return (
    <li className={styles.row}>
      <PayMethodMark brand={row.brand} icon={row.icon} />
      <div className={styles.text}>
        <span className={styles.label}>{row.label}</span>
        {row.account && <span className={styles.account}>{row.account}</span>}
        {row.lines.map((line) => (
          <span key={line} className={styles.line}>
            {line}
          </span>
        ))}
      </div>
      {row.href ? (
        <a
          className={styles.open}
          href={row.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={fmt(copy.openLabel, { label: row.label })}
        >
          <Icon name="share-box" size={14} />
          {copy.open}
        </a>
      ) : (
        <GlassCircleButton
          size={36}
          ariaLabel={copied ? copy.copied : fmt(copy.copy, { label: row.label })}
          onClick={() => void writeClipboard(row.value).then(setCopied)}
        >
          <Icon name={copied ? "check" : "copy"} size={17} />
        </GlassCircleButton>
      )}
    </li>
  )
}

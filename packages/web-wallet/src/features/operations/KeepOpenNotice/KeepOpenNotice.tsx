import { SAFE_SHOWN_MS } from "@obsidion/wallet-features/operations/operations"
import { GradientSpinner, Icon } from "@obsidion/web-ds"
import { useState, type CSSProperties } from "react"
import { createPortal } from "react-dom"
import { fmt } from "../../../lib/fmt"
import { useOpenSession } from "../../../session/session"
import { useSession } from "../../../session/session"
import { useDomEffect } from "../../../ui/useDomEffect"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { flowCopy } from "@obsidion/wallet-features/operations/operationCopy"
import { useKeepOpenNotice } from "@obsidion/wallet-features/flows/operations/useOperations"
import type { TabPlace } from "../TabLine"
import copy from "@obsidion/wallet-features/operations/KeepOpenNotice.copy"
import styles from "./KeepOpenNotice.module.css"

const shown = { "--shown": `${SAFE_SHOWN_MS}ms` } as CSSProperties

/**
 * Says at the top of every page that closing it now would stop a transaction, then that it is sent.
 * Under the shell it sits in `slot`, the room its top bar leaves; elsewhere a phone gets a
 * notification card over the top and a desktop a tab hanging from the window's top edge. A tap
 * shrinks the phone card to a strip on the top edge; the browser tab's title says it too.
 */
export function KeepOpenNotice({ slot = null }: { slot?: HTMLElement | null }) {
  return useOpenSession() ? <Notice slot={slot} /> : null
}

function Notice({ slot }: { slot: HTMLElement | null }) {
  const notice = useKeepOpenNotice(useSession())
  const phone = usePhoneLayout()
  const [shrunk, shrink] = useState<string>()
  const place: TabPlace = useSession().account ? "tab" : "page"
  const keep = notice?.line === "keep"
  const live = notice ? flowCopy(notice.operation.flow).live : ""
  const title = notice && (keep ? fmt(copy.tabTitle.keep, { live }) : copy.tabTitle.safe)
  useDomEffect(() => {
    if (!title) return
    const was = document.title
    document.title = title
    return () => {
      document.title = was
    }
  }, [title])

  const summary = notice?.operation.summary ?? ""
  const doing = fmt(copy.doing, { live, summary }).trim()
  const ask = phone ? copy.phone : fmt(copy.desktop, { place })
  const at = slot ? ` ${styles.inline}` : ""
  // The hint's first clause is the instruction, so it never truncates; the rest may.
  const hint = keep ? ask : summary
  const cut = hint.indexOf(", ")
  const lead = cut < 0 ? hint : hint.slice(0, cut + 1)
  const rest = cut < 0 ? "" : hint.slice(cut + 2)
  const body =
    notice &&
    (phone ? (
      keep && shrunk === notice.operation.operationId ? null : keep ? (
        <button
          type="button"
          className={styles.card + at}
          data-testid="keep-open-notice"
          data-line={notice.line}
          aria-label={copy.shrink}
          onClick={() => shrink(notice.operation.operationId)}
        >
          <GradientSpinner size={28} />
          <span className={styles.text}>
            <span className={styles.title}>{copy.title}</span>
            <span className={styles.doing}>{doing}</span>
            <span className={styles.ask}>{ask}</span>
          </span>
          <span className={styles.progress} />
        </button>
      ) : (
        <div
          className={styles.card + at}
          data-testid="keep-open-notice"
          data-line={notice.line}
          style={shown}
          aria-hidden
        >
          <Icon name="check-circle" size={28} color="var(--accent-green)" />
          <span className={styles.text}>
            <span className={styles.title}>{copy.sent}</span>
            <span className={styles.doing}>{summary}</span>
          </span>
        </div>
      )
    ) : (
      <div
        className={styles.tab + at}
        data-testid="keep-open-notice"
        data-line={notice.line}
        data-title={keep ? doing : copy.sent}
        data-min={`${keep ? doing : copy.sent} ${lead}`}
        style={shown}
        aria-hidden
      >
        <span className={styles.buddy} />
        <span className={styles.text}>
          <strong>{keep ? doing : copy.sent}</strong>
          <span className={styles.ask}>
            <span className={styles.lead}>{lead}</span>
            {rest && " "}
            {rest && <span className={styles.rest}>{rest}</span>}
          </span>
        </span>
        {keep && <span className={styles.progress} />}
      </div>
    ))
  return (
    <>
      <p className={styles.announce} aria-live="polite">
        {notice && (keep ? [copy.title, doing, ask] : [copy.sent, summary]).join(". ")}
      </p>
      {notice && phone && keep && shrunk === notice.operation.operationId && (
        <span
          className={styles.strip}
          data-testid="keep-open-notice"
          data-line={notice.line}
          data-shrunk
          aria-hidden
        >
          <span className={styles.progress} />
        </span>
      )}
      {body && (slot ? createPortal(body, slot) : body)}
    </>
  )
}

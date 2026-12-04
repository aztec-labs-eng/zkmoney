import { SAFE_SHOWN_MS } from "@obsidion/wallet-features/operations/operations"
import { GradientSpinner, Icon } from "@obsidion/web-ds"
import { useRef, useState, type CSSProperties } from "react"
import { createPortal } from "react-dom"
import { fmt } from "../../../lib/fmt"
import { useOpenSession, useSession } from "../../../session/session"
import { useDomEffect, useDomLayoutEffect } from "../../parts/useDomEffect"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { flowCopy } from "@obsidion/wallet-features/operations/operationCopy"
import { useKeepOpenNotice } from "@obsidion/wallet-features/flows/operations/useOperations"
import type { TabPlace } from "../TabLine"
import copy from "@obsidion/wallet-features/operations/KeepOpenNotice.copy"
import { useAttention, useNoticeAttention } from "../../parts/AttentionProvider/AttentionProvider"
import styles from "./KeepOpenNotice.module.css"

const shown = { "--shown": `${SAFE_SHOWN_MS}ms` } as CSSProperties

/**
 * Says at the top of every page that closing it now would stop a transaction, then that it is sent.
 * Under the shell it sits in `slot`, the room its top bar leaves; elsewhere a phone gets a
 * notification card over the top and a desktop a tab hanging from the window's top edge. A tap
 * shrinks the phone card to a strip on the top edge; the browser tab's title says it too. An open
 * sheet hides it, since the sheet says the same; the tab's title still does.
 */
export function KeepOpenNotice({ slot = null }: { slot?: HTMLElement | null }) {
  return useOpenSession() ? <Notice slot={slot} /> : null
}

function Notice({ slot }: { slot: HTMLElement | null }) {
  const current = useKeepOpenNotice(useSession())
  const notice = useAttention().sheetOpen ? undefined : current
  useNoticeAttention(notice !== undefined)
  const phone = usePhoneLayout()
  const [shrunk, shrink] = useState<string>()
  const place: TabPlace = useSession().account ? "tab" : "page"
  const keep = current?.line === "keep"
  const live = current ? flowCopy(current.operation.flow).live : ""
  const title = current && (keep ? fmt(copy.tabTitle.keep, { live }) : copy.tabTitle.safe)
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

  // The hint goes whole once its first clause no longer fits beside the title, and the tab closes
  // up around the title rather than keeping the hint's room empty.
  const tabRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const strongRef = useRef<HTMLElement>(null)
  const leadRef = useRef<HTMLSpanElement>(null)
  const [titleOnly, setTitleOnly] = useState(false)
  useDomLayoutEffect(() => {
    const tab = tabRef.current
    const text = textRef.current
    const room = slot?.parentElement
    if (!tab || !text || !room || typeof ResizeObserver === "undefined") return
    const fit = () => {
      const strong = strongRef.current
      const lead = leadRef.current
      if (!strong || !lead) return
      const need =
        tab.offsetWidth -
        text.offsetWidth +
        strong.scrollWidth +
        parseFloat(getComputedStyle(text).columnGap) +
        lead.offsetWidth
      setTitleOnly(room.clientWidth < need)
    }
    const observer = new ResizeObserver(fit)
    observer.observe(room)
    observer.observe(tab)
    return () => observer.disconnect()
  }, [slot, phone, notice?.line, doing, hint])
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
        ref={tabRef}
        className={styles.tab + at}
        data-testid="keep-open-notice"
        data-line={notice.line}
        data-fit={slot && titleOnly ? "title" : undefined}
        title={`${keep ? doing : copy.sent} · ${hint}`}
        style={shown}
        aria-hidden
      >
        <span className={styles.buddy} />
        <span className={styles.text} ref={textRef}>
          <strong ref={strongRef}>{keep ? doing : copy.sent}</strong>
          <span className={styles.ask}>
            <span className={styles.lead} ref={leadRef}>
              {lead}
            </span>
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

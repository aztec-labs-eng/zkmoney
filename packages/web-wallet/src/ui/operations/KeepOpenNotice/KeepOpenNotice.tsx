import { SAFE_SHOWN_MS } from "@obsidion/wallet-features/operations/operations"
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

export function KeepOpenNotice({ slot = null }: { slot?: HTMLElement | null }) {
  return useOpenSession() ? <Notice slot={slot} /> : null
}

function Notice({ slot }: { slot: HTMLElement | null }) {
  const notice = useKeepOpenNotice(useSession())
  const { sheets } = useAttention()
  useNoticeAttention(notice !== undefined)
  const phone = usePhoneLayout()
  const place: TabPlace = useSession().account ? "tab" : "page"
  const keep = notice?.line === "keep"
  const failed = notice?.line === "failed"
  const flow = notice?.operation.flow ?? ""
  const live = notice ? flowCopy(notice.operation.flow).live : ""
  const summary = notice?.operation.summary ?? ""
  const title = notice && !failed && (keep ? fmt(copy.tabTitle.keep, { live }) : copy.tabTitle.safe)
  useDomEffect(() => {
    if (!title) return
    const was = document.title
    document.title = title
    return () => {
      document.title = was
    }
  }, [title])

  const own = copy.own[flow]
  const subject = keep
    ? own?.doing ?? fmt(copy.doing, { live, summary }).trim()
    : failed
    ? flowCopy(flow).failed
    : own?.done ?? copy.done[flow] ?? copy.sent
  const until = copy.until[flow] ?? copy.untilSent
  const hint = keep
    ? fmt(phone ? copy.keepPhone : copy.keep, { place, until })
    : failed
    ? copy.failed[flow] ?? ""
    : own
    ? ""
    : fmt(copy.safe, { summary })
  const over = sheets > 0
  const inline = !!slot && !over
  const tab = useRef<HTMLDivElement>(null)
  useDomLayoutEffect(() => {
    const el = tab.current
    if (!over || !el || typeof el.showPopover !== "function") return
    if (el.matches(":popover-open")) el.hidePopover()
    el.showPopover()
  }, [over, sheets, notice?.line])

  const anchor = useRef<HTMLDivElement>(null)
  const [pin, setPin] = useState<{ center: number; room: number; stacked: boolean }>()
  const pinnable = inline && !phone
  useDomLayoutEffect(() => {
    const el = anchor.current
    if (!pinnable || !el) return setPin(undefined)
    const place = () => {
      const r = el.getBoundingClientRect()
      const wrapped = !!el.closest(".zkm-top-bar--banner-wrapped")
      const text = el.querySelector(`.${styles.text}`)?.getBoundingClientRect()
      const line = text ? text.right - r.left + parseFloat(getComputedStyle(el).paddingRight) : 0
      const nav = document.querySelector<HTMLElement>(".zkm-side-nav")
      const bar = el.closest<HTMLElement>(".zkm-top-bar")
      const start = nav
        ? nav.getBoundingClientRect().left + parseFloat(getComputedStyle(nav).paddingLeft)
        : r.left
      const end = bar
        ? bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight)
        : r.right
      const room = end - start
      const half = Math.min(line, room) / 2
      const center = Math.min(Math.max(r.left + r.width / 2, start + half), end - half)
      const next = { center, room, stacked: line > room }
      setPin((was) =>
        wrapped
          ? undefined
          : was?.center === next.center && was.room === next.room && was.stacked === next.stacked
          ? was
          : next,
      )
    }
    place()
    if (typeof ResizeObserver === "undefined") return
    const watch = new ResizeObserver(place)
    watch.observe(el)
    watch.observe(document.documentElement)
    const bar = el.closest(".zkm-top-bar")
    const marks = new MutationObserver(place)
    if (bar) marks.observe(bar, { attributes: true, attributeFilter: ["class"] })
    return () => {
      watch.disconnect()
      marks.disconnect()
    }
  }, [pinnable, notice?.line, subject, hint])
  const pinned = pinnable && pin !== undefined

  const tabOf = (role: "tab" | "room") =>
    notice && (
      <div
        ref={role === "room" || (inline && !pinned) ? anchor : tab}
        className={[
          styles.tab,
          inline && styles.inline,
          phone && styles.phone,
          role === "room" && styles.room,
          role === "tab" && pinned && styles.pinned,
          role === "tab" && pinned && pin.stacked && styles.stacked,
        ]
          .filter(Boolean)
          .join(" ")}
        popover={role === "tab" && over ? "manual" : undefined}
        data-testid={role === "tab" ? "keep-open-notice" : undefined}
        data-line={notice.line}
        title={hint ? `${subject} · ${hint}` : subject}
        style={{
          ...(keep ? undefined : shown),
          ...(role === "tab" && pinned ? { left: pin.center, maxWidth: pin.room } : undefined),
        }}
        aria-hidden
      >
        <span className={styles.buddy} />
        <span className={styles.text}>
          <strong>{subject}</strong>
          {hint && <span className={styles.ask}>{hint}</span>}
        </span>
        {keep && <span className={styles.progress} />}
      </div>
    )
  return (
    <>
      <p className={styles.announce} aria-live="polite">
        {notice && (hint ? `${subject}. ${hint}` : subject)}
      </p>
      {notice && inline && createPortal(tabOf(pinned ? "room" : "tab"), slot)}
      {notice && (!inline || pinned) && tabOf("tab")}
    </>
  )
}

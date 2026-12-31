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

/**
 * The one place that says to keep the tab open while a transaction is made here, then that it is
 * sent and the tab may close. It hangs from the window's top edge. Under the shell it sits in
 * `slot`, the room its top bar leaves; over an open sheet it rises into the top layer above it. The
 * browser tab's title says it too. A failure shows for the same moment, then the bell keeps it.
 */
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
  // Over a sheet it joins the top layer, raised again whenever another sheet opens on top.
  const over = sheets > 0
  const inline = !!slot && !over
  const tab = useRef<HTMLDivElement>(null)
  useDomLayoutEffect(() => {
    const el = tab.current
    if (!over || !el || typeof el.showPopover !== "function") return
    if (el.matches(":popover-open")) el.hidePopover()
    el.showPopover()
  }, [over, sheets, notice?.line])

  // On a desktop the tab is drawn fixed to the window's top edge, centered in the room the top bar
  // leaves beside its actions, so it stays put while the page overscrolls. A hidden copy spans that
  // room and measures the tab's one line. The tab may run wider than the room, over the actions, as
  // far as the side nav's inner edge and the page's right edge; short of that, it stacks its hint
  // under the subject.
  const anchor = useRef<HTMLDivElement>(null)
  const [pin, setPin] = useState<{
    center: number
    room: number
    stacked: boolean
    toMiddle: number
  }>()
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
      // A request link's notice first shows over the middle of the page, beside the side nav.
      const toMiddle =
        ((nav ? nav.getBoundingClientRect().right : 0) + window.innerWidth) / 2 - center
      const next = { center, room, stacked: line > room, toMiddle }
      setPin((was) =>
        wrapped
          ? undefined
          : was?.center === next.center &&
            was.room === next.room &&
            was.stacked === next.stacked &&
            was.toMiddle === next.toMiddle
          ? was
          : next,
      )
    }
    place()
    if (typeof ResizeObserver === "undefined") return
    const watch = new ResizeObserver(place)
    watch.observe(el)
    watch.observe(document.documentElement)
    // The bar marks a wrap after its own measure, often with no size change left for `watch` to see.
    const bar = el.closest(".zkm-top-bar")
    const marks = new MutationObserver(place)
    if (bar) marks.observe(bar, { attributes: true, attributeFilter: ["class"] })
    return () => {
      watch.disconnect()
      marks.disconnect()
    }
  }, [pinnable, notice?.line, subject, hint])
  const pinned = pinnable && pin !== undefined

  // A request link's hand-out shows no wait, so its notice first arrives in the middle of the screen
  // over a dim. It arrives once per operation, on the screen where it began: another screen's bar
  // draws it in place, even one opened before the arrival ends.
  const [entrance, setEntrance] = useState<{ id: string; slot: HTMLElement; done: boolean }>()
  const operationId = notice?.operation.operationId
  const arrives = inline && keep && flow === "request-link"
  if (arrives && slot && operationId && entrance?.id !== operationId)
    setEntrance({ id: operationId, slot, done: false })
  const arriving =
    arrives && entrance?.id === operationId && entrance?.slot === slot && !entrance?.done
  const scrim = arriving && (
    <div
      className={pinned ? styles.scrim : `${styles.scrim} ${styles.within}`}
      data-testid="keep-open-scrim"
      onAnimationEnd={() => setEntrance((was) => was && { ...was, done: true })}
      aria-hidden
    />
  )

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
          role === "tab" && arriving && styles.arrive,
          role === "tab" && arrives && !arriving && styles.settled,
        ]
          .filter(Boolean)
          .join(" ")}
        popover={role === "tab" && over ? "manual" : undefined}
        data-testid={role === "tab" ? "keep-open-notice" : undefined}
        data-line={notice.line}
        title={hint ? `${subject} · ${hint}` : subject}
        style={{
          ...(keep ? undefined : shown),
          ...(role === "tab" && pinned
            ? {
                left: pin.center,
                maxWidth: pin.room,
                ["--to-middle" as string]: `${pin.toMiddle}px`,
              }
            : undefined),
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
      {scrim && (pinned ? scrim : createPortal(scrim, slot))}
      <p className={styles.announce} aria-live="polite">
        {notice && (hint ? `${subject}. ${hint}` : subject)}
      </p>
      {notice && inline && createPortal(tabOf(pinned ? "room" : "tab"), slot)}
      {notice && (!inline || pinned) && tabOf("tab")}
    </>
  )
}

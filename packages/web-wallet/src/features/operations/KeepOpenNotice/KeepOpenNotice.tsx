import { useStore } from "@obsidion/front-core"
import { GradientSpinner, Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { openedSession, useSession } from "../../../session/session"
import { useDomEffect } from "../../../ui/useDomEffect"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { flowCopy } from "../operationCopy"
import { useKeepOpenNotice } from "../operations"
import { tabLineText, type TabPlace } from "../TabLine"
import copy from "./KeepOpenNotice.copy"
import styles from "./KeepOpenNotice.module.css"

/**
 * Says at the top of every page that closing it now would stop a transaction, then that it is sent.
 * A phone gets a notification card over the top bar, a desktop a tab hanging from the window's top
 * edge, and the browser tab's title says it in the tab strip.
 */
export function KeepOpenNotice() {
  return useStore(openedSession) ? <Notice /> : null
}

function Notice() {
  const notice = useKeepOpenNotice()
  const phone = usePhoneLayout()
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
  const safe = tabLineText("safe", place)
  const ask = phone ? copy.phone : fmt(copy.desktop, { place })
  return (
    <>
      <p className={styles.announce} aria-live="polite">
        {notice && (keep ? [copy.title, doing, ask].join(". ") : safe)}
      </p>
      {notice &&
        (phone ? (
          <div
            className={styles.card}
            data-testid="keep-open-notice"
            data-line={notice.line}
            aria-hidden
          >
            {keep ? (
              <GradientSpinner size={28} />
            ) : (
              <Icon name="check-circle" size={28} color="var(--accent-green)" />
            )}
            <span className={styles.text}>
              <span className={styles.title}>{keep ? copy.title : safe}</span>
              <span className={styles.doing}>{keep ? doing : summary}</span>
              {keep && <span className={styles.ask}>{ask}</span>}
            </span>
            {keep && <span className={styles.progress} />}
          </div>
        ) : (
          <div
            className={styles.tab}
            data-testid="keep-open-notice"
            data-line={notice.line}
            aria-hidden
          >
            <span className={styles.buddy} />
            <span className={styles.text}>
              <strong>{keep ? doing : safe}</strong>
              {keep && <span className={styles.ask}>{ask}</span>}
            </span>
            {keep && <span className={styles.progress} />}
          </div>
        ))}
    </>
  )
}

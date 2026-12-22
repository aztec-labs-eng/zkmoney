import { Icon } from "@obsidion/web-ds"
import { useState } from "react"
import {
  useLeavingLosesTransaction,
  type OpenSession,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { formatUtcDate } from "../../lib/date"
import { fmt, fmtNodes } from "../../lib/fmt"
import { reloadPage } from "../../platform/storage/pageExit"
import copy from "./ConfigNotice.copy"
import "./configNotice.css"

interface NoticeStripProps {
  tone: "warning" | "danger"
  children: React.ReactNode
  action?: React.ReactNode
}

function NoticeStrip({ tone, children, action }: NoticeStripProps) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null
  return (
    <div className={`ww-config-notice ww-config-notice--${tone}`} role="status">
      <Icon
        name="alert-circle"
        size={18}
        color={tone === "danger" ? "var(--accent-pink)" : "var(--accent-gold)"}
      />
      <span className="ww-config-notice__text">{children}</span>
      {action}
      <button
        type="button"
        className="zkm-btn-reset ww-config-notice__dismiss"
        aria-label={copy.dismiss}
        onClick={() => setDismissed(true)}
      >
        <Icon name="x" size={14} strokeWidth={2.5} />
      </button>
    </div>
  )
}

export interface BakedProfileNoticeProps {
  publishedAt: string
  forced?: boolean
  expired?: boolean
  settingsPath?: string
  reload?: () => void
  session: OpenSession
}

export function BakedProfileNotice({
  publishedAt,
  forced = false,
  expired = false,
  settingsPath,
  reload = () => void reloadPage(),
  session,
}: BakedProfileNoticeProps) {
  const losesTransaction = useLeavingLosesTransaction(session)
  const date = formatUtcDate(publishedAt)
  const action = forced ? (
    settingsPath && (
      <a className="ww-config-notice__action" href={settingsPath}>
        {copy.settings}
      </a>
    )
  ) : (
    <button
      type="button"
      className="zkm-btn-reset ww-config-notice__action"
      onClick={reload}
      disabled={losesTransaction}
    >
      {copy.reload}
    </button>
  )
  return (
    <NoticeStrip tone="warning" action={action}>
      {forced
        ? fmt(expired ? copy.forcedExpired : copy.forced, { date })
        : fmt(copy.unreachable, { date })}
    </NoticeStrip>
  )
}

export interface CustomProfileNoticeProps {
  url: string
  settingsPath?: string
}

export function CustomProfileNotice({ url, settingsPath }: CustomProfileNoticeProps) {
  return (
    <NoticeStrip
      tone="danger"
      action={
        settingsPath && (
          <a className="ww-config-notice__action" href={settingsPath}>
            {copy.settings}
          </a>
        )
      }
    >
      {fmtNodes(copy.custom, { url: <strong>{url}</strong> })}
    </NoticeStrip>
  )
}

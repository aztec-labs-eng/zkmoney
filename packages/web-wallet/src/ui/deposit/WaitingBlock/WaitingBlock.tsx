import type { ReactNode } from "react"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useSecondsSince } from "@obsidion/wallet-features/flows/deposit/useSecondsSince"
import { CheckAgainPill } from "../../parts/CheckAgainPill/CheckAgainPill"
import copy from "@obsidion/wallet-features/deposit/WaitingBlock/WaitingBlock.copy"

export function WaitingBlock({
  title = copy.title,
  line,
  lastReadAt,
  readError = false,
  checking,
  onCheck,
  action,
  card = false,
}: {
  title?: string
  line: string
  lastReadAt?: number
  readError?: boolean
  checking: boolean
  onCheck?: () => void
  action?: ReactNode
  card?: boolean
}) {
  const session = useSession()
  const sinceRead = useSecondsSince(session, lastReadAt)
  const pill = onCheck && (
    <CheckAgainPill
      clock={session.page}
      checking={checking}
      onClick={onCheck}
      testId="deposit-check-again"
    />
  )
  if (card)
    return (
      <div className="ww-deposit-sheet__status ww-deposit-sheet__status--waiting">
        <span className="ww-deposit-sheet__dot ww-deposit-sheet__dot--pulse" />
        <span className="ww-deposit-sheet__status-text">
          <span className="ww-deposit-sheet__status-lines">
            <b>{title}</b>
            {(readError || line) && (
              <span data-testid="deposit-balance">{readError ? copy.readError : line}</span>
            )}
          </span>
          {(sinceRead !== undefined || pill) && (
            <span className="ww-deposit-sheet__checked">
              {sinceRead !== undefined && fmt(copy.lastChecked, { seconds: sinceRead })}
              {pill}
            </span>
          )}
        </span>
      </div>
    )
  return (
    <div className="ww-deposit-sheet__live">
      <span className="ww-deposit-sheet__status-text">
        <b>
          <span className="ww-deposit-sheet__dot ww-deposit-sheet__dot--pulse" />
          {title}
        </b>
        <span data-testid="deposit-balance">
          {readError
            ? copy.readError
            : sinceRead !== undefined
            ? fmt(copy.lineChecked, {
                line,
                checked: fmt(copy.lastChecked, { seconds: sinceRead }),
              })
            : line}
        </span>
        {action ? (
          <span className="ww-send-to__note">
            {pill}
            {action}
          </span>
        ) : (
          pill
        )}
      </span>
    </div>
  )
}

import { useEffect, useState, type ReactNode } from "react"
import { Icon, Spinner } from "@obsidion/web-ds"
import loopRightIcon from "../assets/deposit/loop-right-line.svg"

/** The least a press spins for, so a read that answers at once still shows it ran. */
const CHECK_SPIN_MS = 700
const CHECKED_MS = 1500

/** Reads a figure again: spins while the read is out, then says it checked. */
export function CheckAgainPill({
  checking,
  onClick,
  testId,
}: {
  checking: boolean
  onClick: () => void
  testId?: string
}) {
  const [pressedAt, setPressedAt] = useState<number>()
  const [spun, setSpun] = useState(false)
  const [checked, setChecked] = useState(false)
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (pressedAt === undefined) return
    // eslint-disable-next-line local/timer-in-view -- ZKM-1806
    const timer = setTimeout(() => setSpun(true), CHECK_SPIN_MS)
    return () => clearTimeout(timer)
  }, [pressedAt])
  const busy = checking || (pressedAt !== undefined && !spun)
  if (pressedAt !== undefined && !busy) {
    setChecked(true)
    setPressedAt(undefined)
  }
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!checked) return
    // eslint-disable-next-line local/timer-in-view -- ZKM-1806
    const timer = setTimeout(() => setChecked(false), CHECKED_MS)
    return () => clearTimeout(timer)
  }, [checked])
  return (
    <button
      type="button"
      className="zkm-btn-reset ww-deposit-sheet__check"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={() => {
        setChecked(false)
        setSpun(false)
        setPressedAt(Date.now())
        onClick()
      }}
      data-testid={testId}
    >
      {checked ? "Checked" : "Check again"}
      {busy ? (
        <Spinner size={11} color="var(--text-primary)" />
      ) : checked ? (
        <Icon name="check" size={11} />
      ) : (
        <img src={loopRightIcon} alt="" width={11} height={11} />
      )}
    </button>
  )
}

/**
 * A watched address while its deposit is awaited: what it holds, when it was last read, and the
 * pill that reads it again. The caller owns the reads; this only shows them.
 */
export function WaitingBlock({
  title = "Waiting for deposit",
  line,
  lastReadAt,
  readError = false,
  checking,
  onCheck,
  action,
  card = false,
}: {
  title?: string
  /** The balance at the address, or how short a partial deposit falls. */
  line: string
  lastReadAt?: number
  /** The last read failed. */
  readError?: boolean
  /** A read is out. */
  checking: boolean
  /** Reads again; without it there is no pill. */
  onCheck?: () => void
  /** Sits beside the pill. */
  action?: ReactNode
  /** A card with the dot beside the text, and "Last checked" on its own row beside the pill. */
  card?: boolean
}) {
  const [now, setNow] = useState(() => Date.now())
  // "Last checked 8s ago" ticks once a second.
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (lastReadAt === undefined) return
    setNow(Date.now())
    // eslint-disable-next-line local/timer-in-view -- ZKM-1806
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [lastReadAt])
  const sinceRead =
    lastReadAt === undefined ? undefined : Math.max(0, Math.floor((now - lastReadAt) / 1000))
  const pill = onCheck && (
    <CheckAgainPill checking={checking} onClick={onCheck} testId="deposit-check-again" />
  )
  if (card)
    return (
      <div className="ww-deposit-sheet__status ww-deposit-sheet__status--waiting">
        <span className="ww-deposit-sheet__dot ww-deposit-sheet__dot--pulse" />
        <span className="ww-deposit-sheet__status-text">
          <span className="ww-deposit-sheet__status-lines">
            <b>{title}</b>
            {(readError || line) && (
              <span data-testid="deposit-balance">
                {readError
                  ? "Couldn't check this address. Check your connection and try again."
                  : line}
              </span>
            )}
          </span>
          {(sinceRead !== undefined || pill) && (
            <span className="ww-deposit-sheet__checked">
              {sinceRead !== undefined && `Last checked ${sinceRead}s ago`}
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
            ? "Couldn't check this address. Check your connection and try again."
            : `${line}${sinceRead !== undefined ? ` · Last checked ${sinceRead}s ago` : ""}`}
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

/** What the wallet is waiting on the user for, in the callout the sheets use for it. */
export function WalletCallout({ text }: { text: string }) {
  return (
    <div className="ww-deposit-sheet__status ww-deposit-sheet__status--pending" role="status">
      <Icon name="wallet" size={16} color="var(--accent-gold)" />
      <span className="ww-deposit-sheet__status-text">
        <b>{text}</b>
      </span>
    </div>
  )
}

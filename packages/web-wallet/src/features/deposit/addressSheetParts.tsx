import { useEffect, useState, type ReactNode } from "react"
import { GradientText, Icon, Spinner } from "@obsidion/web-ds"
import { StyledQr } from "../../ui/StyledQr"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { useTabBoundOperation } from "../operations/operations"
import type { DepositTokenOption } from "./loadDepositFacts"
import ethBadge from "../../assets/deposit/eth-fill.svg"
import loopRightIcon from "../../assets/deposit/loop-right-line.svg"

/** Why a spotted amount is not simply credited: over the per-transaction limit, or over what capacity takes now. */
export type DepositSpottedProblem = "limit" | "capacity"

/** The coin with its Ethereum badge, on the coin rows and the sheet header. */
export function CoinIcon({ token, size = 44 }: { token: DepositTokenOption; size?: number }) {
  return (
    <span className="ww-deposit-sheet__coin" style={{ width: size, height: size }}>
      <img src={token.icon} alt="" width={size} height={size} />
      <span className="ww-deposit-sheet__coin-badge">
        <img src={ethBadge} alt="" width={10} height={10} />
      </span>
    </span>
  )
}

/** The head of an address sheet: the coin, ringed while busy, or a passed icon; the title; a subtitle. */
export function SheetHead({
  token,
  busy = false,
  icon,
  title,
  subtitle,
  smallSubtitle = false,
}: {
  token: DepositTokenOption
  /** Rings the coin in the bell's colors: gold while this page runs an operation, green otherwise. */
  busy?: boolean
  /** Stands in for the coin. */
  icon?: ReactNode
  title: string
  subtitle?: ReactNode
  smallSubtitle?: boolean
}) {
  const tabBound = !!useTabBoundOperation()
  return (
    <div className="ww-deposit-sheet__head">
      {icon ??
        (busy ? (
          <span className="ww-deposit-sheet__coin-spin" aria-busy="true">
            <span
              className={`ww-deposit-sheet__coin-ring ${tabBound ? "is-tab-bound" : "is-safe"}`}
            />
            <CoinIcon token={token} />
          </span>
        ) : (
          <CoinIcon token={token} />
        ))}
      <GradientText size={24} weight={700}>
        {title}
      </GradientText>
      {subtitle !== undefined && (
        <p className={smallSubtitle ? "ww-deposit-sheet__sub--sm" : ""}>{subtitle}</p>
      )}
    </div>
  )
}

/** `0x7b3E` and the last four stand out, the middle is muted; a short fixture address stays plain. */
function AddressText({ address }: { address: string }) {
  if (address.length < 14) return <>{address}</>
  return (
    <>
      <b>{address.slice(0, 6)}</b>
      {address.slice(6, -6)}
      <em>{address.slice(-6, -4)}</em>
      <b>{address.slice(-4)}</b>
    </>
  )
}

/** One address on its card: the network pill, the code on desktop, the press-to-copy address, and what sits under it. */
export function AddressCard({
  address,
  qrUri,
  icon,
  networkName,
  canCopy,
  onCopy,
  copied,
  pulse = false,
  children,
}: {
  address?: string
  /** What the code encodes; no code without it. */
  qrUri?: string
  /** The token's icon, in the middle of the code. */
  icon: string
  networkName: string
  canCopy: boolean
  onCopy: () => void
  copied: boolean
  /** The tile breathes while the address is created or watched. */
  pulse?: boolean
  children?: ReactNode
}) {
  const phone = usePhoneLayout()
  return (
    <div className={`ww-deposit-sheet__card${children ? " ww-deposit-sheet__card--live" : ""}`}>
      <span className="ww-deposit-sheet__pill">
        <span>Network</span>
        <b>{networkName}</b>
      </span>
      {!address
        ? !phone && (
            <div className="ww-deposit-sheet__qr ww-deposit-sheet__qr--pulse" aria-hidden="true" />
          )
        : !phone &&
          qrUri && (
            <div className="ww-deposit-sheet__qr-wrap">
              <div
                className={`ww-deposit-sheet__qr${pulse ? " ww-deposit-sheet__qr--pulse" : ""}`}
                aria-label="Deposit address QR code"
              >
                <StyledQr value={qrUri} icon={icon} />
              </div>
              {/* No chip over a breathing tile: the copy feedback there is the button's. */}
              {copied && !pulse && (
                <span className="ww-deposit-sheet__chip">
                  <span className="ww-deposit-sheet__chip-check">
                    <Icon name="check" size={10} color="#fff" strokeWidth={3} />
                  </span>
                  Copied
                </span>
              )}
            </div>
          )}
      {address ? (
        <button
          type="button"
          className="zkm-btn-reset ww-deposit-sheet__addr"
          data-testid="deposit-address"
          title={address}
          aria-label={copied ? "Address copied" : "Copy address"}
          disabled={!canCopy}
          onClick={onCopy}
        >
          <AddressText address={address} />
        </button>
      ) : (
        <span className="ww-deposit-sheet__hint">Waiting for address...</span>
      )}
      {children}
    </div>
  )
}

/** The least a press spins for, so a read that answers at once still shows it ran. */
const CHECK_SPIN_MS = 700
/** How long the pill says Checked after a press. */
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
  useEffect(() => {
    if (pressedAt === undefined) return
    setSpun(false)
    const timer = setTimeout(() => setSpun(true), CHECK_SPIN_MS)
    return () => clearTimeout(timer)
  }, [pressedAt])
  const busy = checking || (pressedAt !== undefined && !spun)
  useEffect(() => {
    if (pressedAt === undefined || busy) return
    setChecked(true)
    setPressedAt(undefined)
  }, [pressedAt, busy])
  // Its own effect: the reset of pressedAt above would cancel a timer armed there.
  useEffect(() => {
    if (!checked) return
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

/** One label and value line of the limits drawer. */
export interface LimitsRowData {
  label: string
  value: ReactNode
  info?: ReactNode
  action?: ReactNode
  testId?: string
}

export function LimitsRow({ label, value, info, action, testId }: LimitsRowData) {
  return (
    <div className="ww-deposit-sheet__row">
      <span>
        {label}
        {info}
      </span>
      <b>
        <span data-testid={testId}>{value}</span>
        {action}
      </b>
    </div>
  )
}

/** The limits and fees drawer: a summary row closed; the rows and a note slot open. */
export function LimitsDrawer({
  label = "Limits and fees",
  summary,
  rows = [],
  children,
}: {
  label?: string
  summary: ReactNode
  rows?: LimitsRowData[]
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="ww-deposit-sheet__limits" data-testid="address-limits">
      <button
        type="button"
        className="zkm-btn-reset ww-deposit-sheet__limits-head"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{label}</span>
        <b>
          {summary}
          <Icon name={open ? "chevron-up" : "chevron-down"} size={12} />
        </b>
      </button>
      {open && (
        <div className="ww-deposit-sheet__limits-body">
          {rows.map((row) => (
            <LimitsRow key={row.label} {...row} />
          ))}
          {children}
        </div>
      )}
    </div>
  )
}

/** Whole seconds since `at`, ticking once a second; undefined without a time. */
function useSecondsSince(at?: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (at === undefined) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [at])
  return at === undefined ? undefined : Math.max(0, Math.floor((now - at) / 1000))
}

type WaitingBlockProps =
  | {
      state: "waiting"
      /** The balance read at the address, as `0 USDC`. */
      balance?: string
      /** The whole line in place of the balance read, such as a shortfall. */
      line?: string
      lastReadAt?: number
      /** The last balance read failed. */
      readError?: boolean
      /** A balance read is out. */
      checking?: boolean
      /** Reads now; no pill without it. */
      onCheck?: () => void
      /** Sits beside the pill. */
      action?: ReactNode
    }
  | {
      state: "spotted"
      /** What the funds are doing, in bold. */
      label?: string
      /** The amount seen, as `50 USDC`; unknown once the address is swept. */
      sent?: string
      /** What it credits after the fee, as a `$` figure. */
      arriving?: string
      /** Minutes from spotted to credited; unknown until the chain's timing is read. */
      arrivalMinutes?: number
      problem?: DepositSpottedProblem
    }

/** The live status of one address: the watched balance with a Check again, or the spotted amount and where it goes. */
export function WaitingBlock(props: WaitingBlockProps) {
  const sinceRead = useSecondsSince(props.state === "waiting" ? props.lastReadAt : undefined)
  if (props.state === "waiting") {
    const { balance, line, readError, checking = false, onCheck, action } = props
    return (
      <div className="ww-deposit-sheet__live">
        <span className="ww-deposit-sheet__status-text">
          <b>
            <span className="ww-deposit-sheet__dot" />
            Waiting for deposit
          </b>
          <span data-testid="deposit-balance">
            {readError
              ? "Couldn't check this address. Check your connection and try again."
              : `${line ?? `Balance at this address: $${balance ?? ""}`}${
                  sinceRead !== undefined ? ` · Last checked ${sinceRead}s ago` : ""
                }`}
          </span>
          {(onCheck || action) && (
            <span className="ww-deposit-sheet__live-actions">
              {onCheck && (
                <CheckAgainPill
                  checking={checking}
                  onClick={onCheck}
                  testId="deposit-check-again"
                />
              )}
              {action}
            </span>
          )}
        </span>
      </div>
    )
  }
  const { label = "Arriving in your balance", sent, arriving, arrivalMinutes, problem } = props
  const wait =
    problem === "capacity"
      ? "once capacity frees up"
      : arrivalMinutes === undefined
      ? "a few min"
      : `~${arrivalMinutes} min`
  const detail = [
    sent && `${sent} sent`,
    problem === "limit" ? "recovery needed" : arriving && `${arriving} arriving`,
    problem !== "limit" && wait,
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <div
      className={`ww-deposit-sheet__status ${
        problem === "limit" ? "ww-deposit-sheet__status--held" : "ww-deposit-sheet__status--spotted"
      }`}
    >
      <span className="ww-deposit-sheet__dot" />
      <span className="ww-deposit-sheet__status-text">
        <b>
          {problem === "limit"
            ? "Over the limit"
            : problem === "capacity"
            ? "Waiting for capacity"
            : label}
        </b>
        <span data-testid="deposit-arriving">{detail}</span>
      </span>
      {problem !== "limit" && <Spinner size={26} />}
    </div>
  )
}

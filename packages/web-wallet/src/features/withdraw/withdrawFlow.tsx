/** The old-version Withdraw's full-screen frame and the Figma pieces its steps share. */
import { useEffect, useRef, type ReactNode } from "react"
import { getAddress, type Address } from "viem"
import { GradientInitialAvatar, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { BrandLockup } from "../../ui/BrandLockup"
import { loadWalletIdentity } from "../identity/walletIdentity"
import arrowLeft from "../../assets/withdraw/arrow-left-s.svg"
import arrowRightUp from "../../assets/withdraw/arrow-right-up.svg"
import bgCircle from "../../assets/withdraw/bg-circle.svg"
import checkCircle16 from "../../assets/withdraw/check-circle-16.svg"
import checkCircle22 from "../../assets/withdraw/check-circle-22.svg"
import quillPen from "../../assets/withdraw/quill-pen.svg"
import radioOn from "../../assets/withdraw/radio-on.svg"
import ringGlow from "../../assets/withdraw/ring-glow.svg"
import ringProgress from "../../assets/withdraw/ring-progress.svg"
import ringTrack from "../../assets/withdraw/ring-track.svg"
import stepActive from "../../assets/withdraw/step-active.svg"
import stepDone from "../../assets/withdraw/step-done.svg"
import stepPending from "../../assets/withdraw/step-pending.svg"
import triangleDanger from "../../assets/withdraw/triangle-danger.svg"
import triangleWarn from "../../assets/withdraw/triangle-warn.svg"
import "./withdrawFlow.css"

/** The Figma's short form: `0x12f4…39ab`. */
export const shortAddr = (address: Address) => `${address.slice(0, 6)}…${address.slice(-4)}`

export const glyphs = {
  withdraw: <img src={arrowRightUp} alt="" width={28} height={28} />,
  sign: <img src={quillPen} alt="" width={28} height={28} />,
  done: <Icon name="check-circle" size={28} />,
}

/**
 * One step. `split` puts the intro and actions beside the content on desktop; `single` is one
 * column, for the steps that only wait.
 */
export function WithdrawFrame(props: {
  onBack?: () => void
  layout?: "split" | "single"
  hero?: ReactNode
  heroTone?: "warn" | "danger"
  /** Above the title in place of the hero box, as Done's badge. */
  art?: ReactNode
  eyebrow?: string
  title: string
  /** W2's smaller title, beside its options. */
  compact?: boolean
  lead?: ReactNode
  /** Above the intro, as a banner or the proof's ring. */
  before?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** Over the frame, as the passkey sheet. */
  overlay?: ReactNode
}) {
  const identity = loadWalletIdentity()
  const hero = props.hero !== undefined || props.art !== undefined
  return (
    <div className="ww-wf" data-layout={props.layout ?? "split"} data-testid="withdraw-flow">
      <div className="ww-wf__bg" aria-hidden>
        <img src={bgCircle} alt="" />
      </div>
      <div className="ww-wf__top">
        {props.onBack && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-wf__back"
            aria-label="Back"
            onClick={props.onBack}
          >
            <img src={arrowLeft} alt="" width={20} height={20} />
          </button>
        )}
        {/* Desktop shows the brand on every step, and its footer holds Back. */}
        <span className="ww-wf__brand" data-step-back={!!props.onBack || undefined}>
          <BrandLockup />
        </span>
        {identity?.handle && (
          <div className="ww-wf__account">
            <GradientInitialAvatar name={identity.handle} size={28} />
            <span>
              <b>{identity.handle}</b>
              <small>.zk.money</small>
            </span>
          </div>
        )}
      </div>
      <div className="ww-wf__panel">
        <div className="ww-wf__body" data-hero={hero || undefined}>
          {props.before}
          <div className="ww-wf__intro" data-compact={props.compact || undefined}>
            {props.art}
            {props.hero !== undefined && (
              <div className="ww-wf__hero" data-tone={props.heroTone}>
                <div className="ww-wf__glyph">{props.hero}</div>
              </div>
            )}
            <div className="ww-wf__header">
              {props.eyebrow && <span className="ww-wf__eyebrow">{props.eyebrow}</span>}
              <h1 className="ww-wf__title">{props.title}</h1>
              {props.lead && <p className="ww-wf__lead">{props.lead}</p>}
            </div>
          </div>
          {props.children && <div className="ww-wf__content">{props.children}</div>}
        </div>
        {props.footer && <div className="ww-wf__footer">{props.footer}</div>}
      </div>
      {props.overlay}
    </div>
  )
}

export const Primary = (props: { title: string; disabled?: boolean; onClick: () => void }) => (
  <PrimaryGradientButton title={props.title} isDisabled={props.disabled} onClick={props.onClick} />
)

export const Tertiary = ({ children, onClick }: { children: string; onClick: () => void }) => (
  <button type="button" className="zkm-btn-reset ww-wf__tertiary" onClick={onClick}>
    {children}
  </button>
)

export const FooterNote = ({ children }: { children: string }) => (
  <p className="ww-wf__note">{children}</p>
)

export function Option(props: {
  checked: boolean
  disabled?: boolean
  title: string
  body: string
  meta?: string
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.checked}
      disabled={props.disabled}
      className="zkm-btn-reset ww-wf__card ww-wf__option"
      onClick={props.onSelect}
    >
      {props.checked ? (
        <img src={radioOn} alt="" width={22} height={22} />
      ) : (
        <span className="ww-wf__radio" />
      )}
      <span className="ww-wf__option-text">
        <b>{props.title}</b>
        <span>{props.body}</span>
        {props.meta && <em>{props.meta}</em>}
      </span>
    </button>
  )
}

export const Fact = ({ children }: { children: string }) => (
  <p className="ww-wf__fact">
    <img src={checkCircle16} alt="" width={16} height={16} />
    {children}
  </p>
)

export type SummaryRow =
  | { label: string; value: string; tone?: "fee" | "free"; total?: boolean; head?: boolean }
  | "divider"

/** Key and value rows. */
export function Summary({ rows }: { rows: SummaryRow[] }) {
  return (
    <div className="ww-wf__card ww-wf__summary">
      {rows.map((row, i) =>
        row === "divider" ? (
          <div key={i} className="ww-wf__divider" />
        ) : (
          <div
            key={i}
            className="ww-wf__kv"
            data-tone={row.tone}
            data-total={row.total || undefined}
            data-head={row.head || undefined}
          >
            <span>{row.label}</span>
            <b>{row.value}</b>
          </div>
        ),
      )}
    </div>
  )
}

/** The step before the browser's passkey prompt (W5, upgrade 2b and 3c). */
export function PasskeySheet(props: {
  eyebrow?: string
  lead?: string
  rows: SummaryRow[]
  onSign: () => void
  onCancel: () => void
}) {
  return (
    <div className="ww-wf__scrim" role="dialog" aria-modal aria-label="Confirm with your passkey">
      <div className="ww-wf__sheet">
        <span className="ww-wf__handle" aria-hidden />
        <div className="ww-wf__intro" data-hero>
          <div className="ww-wf__hero">
            <div className="ww-wf__glyph">{glyphs.sign}</div>
          </div>
          <div className="ww-wf__header">
            {props.eyebrow && <span className="ww-wf__eyebrow">{props.eyebrow}</span>}
            <h2 className="ww-wf__title">Confirm with your passkey</h2>
            <p className="ww-wf__lead">
              {props.lead ?? "Your passkey approves this one action. It costs nothing."}
            </p>
          </div>
        </div>
        <Summary rows={props.rows} />
        <div className="ww-wf__actions">
          <Primary title="Use passkey" onClick={props.onSign} />
          <Tertiary onClick={props.onCancel}>Cancel</Tertiary>
        </div>
      </div>
    </div>
  )
}

/** Shown on Back while leaving would restart the work (Figma 3b). */
export function LeaveSheet(props: { body: string; onStay: () => void; onLeave: () => void }) {
  return (
    <div className="ww-wf__scrim" role="dialog" aria-modal aria-label="Leave now?">
      <div className="ww-wf__sheet">
        <span className="ww-wf__handle" aria-hidden />
        <div className="ww-wf__intro" data-hero>
          <div className="ww-wf__hero" data-tone="warn">
            <div className="ww-wf__glyph">
              <img src={triangleWarn} alt="" width={28} height={28} />
            </div>
          </div>
          <div className="ww-wf__header">
            <h2 className="ww-wf__title">Leave now?</h2>
            <p className="ww-wf__lead">{props.body}</p>
          </div>
        </div>
        <div className="ww-wf__actions">
          <Primary title="Stay and finish" onClick={props.onStay} />
          <Tertiary onClick={props.onLeave}>Leave anyway</Tertiary>
        </div>
      </div>
    </div>
  )
}

/**
 * While `active`, the browser's Back stays on this page and calls `onBack`. Closing the tab is
 * the browser's own prompt's.
 */
export function useBackGuard(active: boolean, onBack: () => void): void {
  const back = useRef(onBack)
  back.current = onBack
  useEffect(() => {
    if (!active) return
    history.pushState(history.state, "")
    const onPop = () => {
      history.pushState(history.state, "")
      back.current()
    }
    window.addEventListener("popstate", onPop)
    return () => {
      window.removeEventListener("popstate", onPop)
      history.back()
    }
  }, [active])
}

/** The address in groups of four, its first and last groups marked, for the user to check. */
export function AddressChunks({ label, address }: { label: string; address: Address }) {
  const hex = getAddress(address).slice(2)
  const groups = Array.from({ length: 10 }, (_, i) => hex.slice(i * 4, i * 4 + 4))
  groups[0] = `0x${groups[0]}`
  const chunk = (g: string, i: number) =>
    i === 0 || i === 9 ? <mark key={i}>{g}</mark> : <span key={i}>{g}</span>
  return (
    <div className="ww-wf__card ww-wf__chunks">
      <span>{label}</span>
      <div>{groups.slice(0, 5).map(chunk)}</div>
      <div>{groups.slice(5).map((g, i) => chunk(g, i + 5))}</div>
    </div>
  )
}

const BANNER_ICON = { danger: triangleDanger, warn: triangleWarn, ok: checkCircle22 }

export const Banner = (props: { tone: keyof typeof BANNER_ICON; title: string; body: string }) => (
  <div className="ww-wf__banner" data-tone={props.tone} role="note">
    <img src={BANNER_ICON[props.tone]} alt="" width={22} height={22} />
    <div>
      <b>{props.title}</b>
      <span>{props.body}</span>
    </div>
  </div>
)

export const KeepOpen = () => (
  <Banner tone="warn" title="Keep zk.money open" body="Leaving now restarts the withdrawal." />
)

export const CannotUndo = () => (
  <Banner
    tone="danger"
    title="This cannot be undone"
    body="Funds leave zk.money for good once sent."
  />
)

export function ProgressRing({ value, caption }: { value: string; caption: string }) {
  return (
    <div className="ww-wf__ring" role="status">
      <img className="ww-wf__ring-glow" src={ringGlow} alt="" />
      <img className="ww-wf__ring-track" src={ringTrack} alt="" />
      <span className="ww-wf__ring-arc" aria-hidden>
        <img src={ringProgress} alt="" />
      </span>
      <span className="ww-wf__ring-label">
        <b>{value}</b>
        <span>{caption}</span>
      </span>
    </div>
  )
}

export type StepState = "done" | "active" | "todo" | "failed"
const STEP_ICON = { done: stepDone, active: stepActive, todo: stepPending }

export function Steps(props: {
  head: [string, string]
  steps: { state: StepState; label: string; detail?: string }[]
}) {
  return (
    <ol className="ww-wf__card ww-wf__steps">
      <li className="ww-wf__steps-head">
        <span>{props.head[0]}</span>
        <b>{props.head[1]}</b>
      </li>
      {props.steps.map((s, i) => (
        <li key={s.label} className="ww-wf__step" data-state={s.state}>
          <span className="ww-wf__rail">
            {s.state === "failed" ? (
              <span className="ww-wf__step-failed">
                <img src={triangleDanger} alt="" width={14} height={14} />
              </span>
            ) : (
              <img src={STEP_ICON[s.state]} alt="" width={24} height={24} />
            )}
            {i < props.steps.length - 1 && <i />}
          </span>
          <span className="ww-wf__step-labels">
            <b>{s.label}</b>
            {s.detail && <span>{s.detail}</span>}
          </span>
        </li>
      ))}
    </ol>
  )
}

/**
 * `/d/<code>`'s page: the link's title, what it has raised and the amounts to pick. A visitor's
 * Donate asks them to log in or create an account; an account's opens the confirm sheet, then
 * sends the donation as a sponsored withdrawal to the link's Ethereum address and shows it going.
 */
import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { exceedsBalance } from "@obsidion/front-core"
import { useScreener, useStore } from "@obsidion/front-core/react"
import type { DonationLink } from "@obsidion/sdk"
import { Icon, PrimaryGradientButton, RadialPurpleBackground, TextField } from "@obsidion/web-ds"
import { withdrawalMaxAtomic } from "@obsidion/wallet-features/limits/withdrawalLimit"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { BrandLockup } from "../../../ui/BrandLockup"
import { usdAtomic } from "../../../ui/format"
import { useLinkSharing } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { useSession } from "../../../session/session"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import { directQuote } from "@obsidion/front-core/headless"
import type { WithdrawStage } from "@obsidion/wallet-features/engine/withdraw/withdrawGateway"
import copy from "../donate.copy"
import { wholeUsd } from "../donationLink"
import { donateFlowDeps, openDonateFlow, type DonateFlow } from "./donateScreenFlow"
import {
  chosenDollars,
  DONATION_PRESETS,
  dollarsAtomic,
  donationMaxDollars,
  initialChoice,
  type DonateChoice,
  type DonateState,
} from "./donateTransition"
import styles from "./DonateScreen.module.css"

/** Any balance: the limit alone bounds it. */
const UNBOUNDED = 2n ** 128n

const dollarsLabel = (dollars: number) => `$${dollars.toLocaleString("en-US")}`

/** The fee a donation's burn pays on top, from the direct withdrawal quote, and the most it lands. */
function useDonationTerms() {
  const { page } = useSession()
  const feeAtomic = directQuote(useStore(page.activeExecutorTerms), 0n, undefined).fee?.floorAtomic
  const limitAtomic = withdrawalMaxAtomic(UNBOUNDED, useTxAmountCap())
  return { feeAtomic, maxDollars: donationMaxDollars(limitAtomic, feeAtomic) }
}

/** An account's donate page and its flow. `start` opens it on a state, for the dev mocks. */
export function DonateScreen({
  link,
  code,
  amount,
  start,
}: {
  link: DonationLink
  code: string
  amount?: number
  start?: Partial<DonateState>
}) {
  const session = useSession()
  const navigate = useNavigate()
  const screener = useScreener()
  const { feeAtomic, maxDollars } = useDonationTerms()
  const flow = useScreenFlow({ link, feeAtomic, screener }, (latest) =>
    openDonateFlow(
      donateFlowDeps(session, {
        choice: initialChoice(amount),
        confirming: false,
        failed: false,
        ...start,
      }),
      latest,
    ),
  )
  const s = useStore(flow.state)
  const balance = useStore(session.balances.view)
  const dollars = chosenDollars(s.choice)
  const over = dollars !== undefined && maxDollars !== undefined && dollars > maxDollars
  const burn =
    dollars !== undefined && feeAtomic !== undefined
      ? dollarsAtomic(dollars) + feeAtomic
      : undefined
  const short = !over && exceedsBalance(balance, burn)
  const [accepted, setAccepted] = useState(false)

  if (s.donated !== undefined)
    return <Donated link={link} code={code} dollars={s.donated} onDone={() => navigate("/")} />
  if (s.stage && !s.confirming) return <Donating link={link} dollars={dollars} stage={s.stage} />

  return (
    <DonatePage
      link={link}
      header={balance.known ? usdAtomic(balance.main?.atomic ?? 0n) : undefined}
      choice={s.choice}
      maxDollars={maxDollars}
      onPreset={flow.preset}
      onOther={flow.other}
      accepted={accepted}
      onAccept={setAccepted}
      footer={
        s.failed ? (
          <div className={styles.failed} role="alert">
            <strong>{copy.failed.title}</strong>
            <span>{copy.failed.body}</span>
          </div>
        ) : short ? (
          <p className={styles.note}>
            {fmt(copy.short, {
              balance: usdAtomic(balance.main?.atomic ?? 0n),
              amount: dollarsLabel(dollars!),
            })}
          </p>
        ) : undefined
      }
      action={
        short ? (
          <PrimaryGradientButton title={copy.addMoney} onClick={() => navigate("/deposit")} />
        ) : (
          <PrimaryGradientButton
            title={
              s.failed
                ? copy.failed.retry
                : dollars === undefined
                ? copy.donate
                : fmt(copy.donateAmount, { amount: dollarsLabel(dollars) })
            }
            isDisabled={
              dollars === undefined ||
              over ||
              !balance.readThisSession ||
              (!!link.terms && !accepted)
            }
            isLoading={!balance.readThisSession}
            onClick={() => {
              if (s.failed) flow.retry()
              flow.confirm()
            }}
          />
        )
      }
    >
      {s.confirming && dollars !== undefined && (
        <ConfirmSheet
          link={link}
          dollars={dollars}
          feeAtomic={feeAtomic}
          stage={s.stage}
          flow={flow}
        />
      )}
    </DonatePage>
  )
}

/** A visitor's donate page: Donate asks them to log in or create an account, then comes back. */
export function DonateVisitorScreen({
  link,
  amount,
  onLogIn,
  onCreate,
  choosing: opened = false,
}: {
  link: DonationLink
  amount?: number
  onLogIn: (dollars: number) => void
  onCreate: (dollars: number) => void
  /** Opens on the log-in or sign-up choice, for the dev mocks. */
  choosing?: boolean
}) {
  const { maxDollars } = useDonationTerms()
  const [choice, setChoice] = useState<DonateChoice>(() => initialChoice(amount))
  const [choosing, setChoosing] = useState(opened)
  const [accepted, setAccepted] = useState(false)
  const dollars = chosenDollars(choice)
  const over = dollars !== undefined && maxDollars !== undefined && dollars > maxDollars
  return (
    <DonatePage
      link={link}
      choice={choice}
      maxDollars={maxDollars}
      onPreset={(value) => setChoice({ kind: "preset", dollars: value })}
      onOther={(text) => setChoice({ kind: "other", text })}
      accepted={accepted}
      onAccept={setAccepted}
      action={
        <PrimaryGradientButton
          title={
            dollars === undefined
              ? copy.donate
              : fmt(copy.donateAmount, { amount: dollarsLabel(dollars) })
          }
          isDisabled={dollars === undefined || over || (!!link.terms && !accepted)}
          onClick={() => setChoosing(true)}
        />
      }
    >
      {choosing && dollars !== undefined && (
        <Modal variant="bare" label={copy.choose.title} onClose={() => setChoosing(false)}>
          <div className={styles.sheet}>
            <h2 className={styles.sheetTitle}>{copy.choose.title}</h2>
            <div className={styles.actions}>
              <PrimaryGradientButton title={copy.choose.logIn} onClick={() => onLogIn(dollars)} />
              <PrimaryGradientButton
                title={copy.choose.create}
                buttonStyle="dark"
                onClick={() => onCreate(dollars)}
              />
            </div>
          </div>
        </Modal>
      )}
    </DonatePage>
  )
}

/** The page both share: the hero, the amounts, the action and the link's terms. */
function DonatePage({
  link,
  header,
  choice,
  maxDollars,
  onPreset,
  onOther,
  accepted,
  onAccept,
  footer,
  action,
  children,
}: {
  link: DonationLink
  /** The account's balance, top right. */
  header?: string
  choice: DonateChoice
  maxDollars: number | undefined
  onPreset: (dollars: number) => void
  onOther: (text: string) => void
  /** Whether the donor ticked the link's terms; Donate waits on it when the link has terms. */
  accepted: boolean
  onAccept: (accepted: boolean) => void
  footer?: ReactNode
  action: ReactNode
  children?: ReactNode
}) {
  return (
    <RadialPurpleBackground className={styles.page}>
      <div className={styles.column} data-testid="donate-page">
        <header className={styles.top}>
          <BrandLockup />
          {header && <span className={styles.balance}>{header}</span>}
        </header>
        <DonateHero link={link} />
        <DonateAmounts
          choice={choice}
          maxDollars={maxDollars}
          onPreset={onPreset}
          onOther={onOther}
        />
        {footer}
        <TermsAccept link={link} accepted={accepted} onChange={onAccept} />
        {action}
        <p className={styles.sees}>
          <Icon name="lock" size={12} />
          {fmt(copy.sees, { title: link.title })}
        </p>
      </div>
      {children}
    </RadialPurpleBackground>
  )
}

function DonateHero({ link }: { link: DonationLink }) {
  const { page } = useSession()
  const total = useStore(page.donationTotal(link.recipient))
  const count = total.status === "ready" ? total.value.count : undefined
  return (
    <section className={styles.hero}>
      <span className={styles.badge}>
        <Icon name="shield-check" size={36} />
      </span>
      <span className={styles.heroTitle}>{fmt(copy.donateTo, { title: link.title })}</span>
      {total.status === "failed" ? (
        <span className={styles.heroSub}>{copy.totalUnavailable}</span>
      ) : (
        <>
          <span className={styles.total} data-loading={total.status !== "ready" || undefined}>
            {total.status === "ready" ? wholeUsd(total.value.total) : "$0"}
          </span>
          <span className={styles.heroSub}>{copy.raised}</span>
          {count !== undefined && count > 0 && (
            <span className={styles.count}>
              {count === 1
                ? copy.count.one
                : fmt(copy.count.many, { count: count.toLocaleString("en-US") })}
            </span>
          )}
        </>
      )}
    </section>
  )
}

function DonateAmounts({
  choice,
  maxDollars,
  onPreset,
  onOther,
}: {
  choice: DonateChoice
  maxDollars: number | undefined
  onPreset: (dollars: number) => void
  onOther: (text: string) => void
}) {
  const other = choice.kind === "other"
  const typed = other ? chosenDollars(choice) : undefined
  const max = maxDollars === undefined ? undefined : dollarsLabel(maxDollars)
  return (
    <div className={styles.amounts}>
      <div className="zkm-amount-chips" role="group" aria-label={copy.otherLabel}>
        {DONATION_PRESETS.map((value) => (
          <Chip
            key={value}
            selected={choice.kind === "preset" && choice.dollars === value}
            onClick={() => onPreset(value)}
          >
            {dollarsLabel(value)}
          </Chip>
        ))}
        <Chip selected={other} onClick={() => !other && onOther("")}>
          {copy.other}
        </Chip>
      </div>
      {other && (
        <TextField
          label={copy.otherLabel}
          value={choice.text}
          onChange={(text) => onOther(text.replace(/[^\d]/g, "").slice(0, 6))}
          placeholder={copy.otherPlaceholder}
          inputMode="numeric"
          autoFocus
          error={
            typed !== undefined && maxDollars !== undefined && typed > maxDollars && max
              ? fmt(copy.otherOver, { max })
              : undefined
          }
          trailing={
            max ? (
              <span className={styles.helper}>{fmt(copy.otherHelper, { max })}</span>
            ) : undefined
          }
        />
      )}
    </div>
  )
}

function Chip({
  selected,
  onClick,
  children,
}: {
  selected: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-amount-chip zkm-pressable zkm-amount-chip--flat",
        selected ? "zkm-amount-chip--selected" : "",
      ].join(" ")}
      aria-pressed={selected}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/** The box a donor ticks to agree to the link's terms before Donate; none when it has no terms. */
function TermsAccept({
  link,
  accepted,
  onChange,
}: {
  link: DonationLink
  accepted: boolean
  onChange: (accepted: boolean) => void
}) {
  if (!link.terms) return null
  return (
    <label className={`ww-deposit-warning__again ${styles.accept}`} data-testid="donate-terms">
      <input type="checkbox" checked={accepted} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {fmtNodes(copy.accept, {
          terms: (
            <a href={link.terms} target="_blank" rel="noopener noreferrer">
              {copy.terms}
            </a>
          ),
        })}
      </span>
    </label>
  )
}

function TermsLink({ link }: { link: DonationLink }) {
  if (!link.terms) return null
  return (
    <a className={styles.terms} href={link.terms} target="_blank" rel="noopener noreferrer">
      {copy.terms}
    </a>
  )
}

function ConfirmSheet({
  link,
  dollars,
  feeAtomic,
  stage,
  flow,
}: {
  link: DonationLink
  dollars: number
  feeAtomic: bigint | undefined
  stage: WithdrawStage | undefined
  flow: DonateFlow
}) {
  const amount = dollarsLabel(dollars)
  const { title } = link
  const rows: [string, ReactNode, string?][] = [
    [copy.confirm.to, title, `${link.recipient.slice(0, 6)}…${link.recipient.slice(-4)}`],
    [copy.confirm.arrivesOn, copy.confirm.ethereum],
    [
      copy.confirm.fee,
      feeAtomic === undefined
        ? copy.confirm.feeLoading
        : feeAtomic === 0n
        ? copy.confirm.free
        : usdAtomic(feeAtomic),
    ],
    [fmt(copy.confirm.sees, { title }), copy.confirm.seesValue, copy.confirm.seesNot],
  ]
  return (
    <Modal
      variant="bare"
      label={fmt(copy.confirm.title, { amount, title })}
      onClose={stage ? undefined : flow.close}
    >
      <div className={styles.sheet} data-testid="donate-confirm">
        <div className={styles.sheetHead}>
          <span className={styles.badgeSmall}>
            <Icon name="shield-check" size={26} />
          </span>
          <h2 className={styles.sheetTitle}>{fmt(copy.confirm.title, { amount, title })}</h2>
        </div>
        <dl className={styles.rows}>
          {rows.map(([label, value, sub]) => (
            <div key={label} className={styles.row}>
              <dt>{label}</dt>
              <dd>
                <span>{value}</span>
                {sub && <small>{sub}</small>}
              </dd>
            </div>
          ))}
        </dl>
        <div className={styles.pair}>
          <PrimaryGradientButton
            title={copy.confirm.cancel}
            buttonStyle="secondary"
            isDisabled={!!stage}
            onClick={flow.close}
          />
          <PrimaryGradientButton
            title={copy.confirm.donate}
            isLoading={!!stage}
            isDisabled={feeAtomic === undefined || !!stage}
            onClick={() => void flow.submit()}
          />
        </div>
        <p className={styles.passkey}>{copy.confirm.passkey}</p>
        <TermsLink link={link} />
      </div>
    </Modal>
  )
}

const STAGE_PROGRESS: Record<WithdrawStage, number> = {
  building: 0.2,
  proving: 0.6,
  submitting: 0.9,
}

function Donating({
  link,
  dollars,
  stage,
}: {
  link: DonationLink
  dollars: number | undefined
  stage: WithdrawStage
}) {
  return (
    <RadialPurpleBackground className={styles.page}>
      <div className={styles.column} data-testid="donate-sending">
        <header className={styles.top}>
          <BrandLockup />
        </header>
        <section className={styles.status}>
          <span className={styles.badge}>
            <Icon name="shield-check" size={36} />
          </span>
          <span className={styles.heroTitle}>{fmt(copy.sending.title, { title: link.title })}</span>
          {dollars !== undefined && <span className={styles.total}>{dollarsLabel(dollars)}</span>}
          <p className={styles.body}>{copy.sending.body}</p>
        </section>
        <div className={styles.progressCard}>
          <div
            className={styles.track}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(STAGE_PROGRESS[stage] * 100)}
          >
            <span style={{ width: `${STAGE_PROGRESS[stage] * 100}%` }} />
          </div>
          <p>{copy.sending.keepOpen}</p>
        </div>
      </div>
    </RadialPurpleBackground>
  )
}

function Donated({
  link,
  code,
  dollars,
  onDone,
}: {
  link: DonationLink
  code: string
  dollars: number
  onDone: () => void
}) {
  const { title } = link
  const amount = dollarsLabel(dollars)
  const { links } = useSession().page.platform
  const { copied, share } = useLinkSharing(
    `${links.origin}/d/${code}`,
    fmt(copy.donateTo, { title }),
  )
  return (
    <RadialPurpleBackground className={styles.page}>
      <div className={styles.column} data-testid="donate-done">
        <header className={styles.top}>
          <BrandLockup />
        </header>
        <section className={styles.status}>
          <span className={styles.check}>
            <Icon name="checkmark" size={40} />
          </span>
          <h1 className={styles.doneTitle}>{fmt(copy.done.title, { amount, title })}</h1>
          <p className={styles.body}>{fmt(copy.done.body, { title })}</p>
        </section>
        <div className={styles.spacer} />
        <div className={styles.receipt}>
          <span className={styles.badgeSmall}>
            <Icon name="shield-check" size={22} />
          </span>
          <span className={styles.receiptText}>
            <strong>{fmt(copy.done.row, { title })}</strong>
            <small>{copy.done.rowWhen}</small>
          </span>
          <span className={styles.receiptAmount}>-{usdAtomic(dollarsAtomic(dollars))}</span>
        </div>
        <div className={styles.pair}>
          <PrimaryGradientButton title={copy.done.close} buttonStyle="secondary" onClick={onDone} />
          <PrimaryGradientButton
            title={copied ? copy.done.copied : copy.done.share}
            onClick={() => void share()}
          />
        </div>
      </div>
    </RadialPurpleBackground>
  )
}

/**
 * The two Earn sheets over the port: Add funds (a stake) and Withdraw to Home (an exit back to
 * L2). Every figure on them is the adapter's quote (the fees, what lands, how long it takes, which
 * check fails) and the CTA enables on `quote.ok` alone; the sheets add no arithmetic of their own
 * beyond naming a Home shortfall. A confirmed move runs as one user operation through the gateway
 * and the sheet leaves through `OperationHandOff` as the withdraw modal does, never on the promise,
 * then floats a progress toast for a moment while the bell carries the move.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react"
import {
  ComingSoonPill,
  ConfirmationSheetDetailRow,
  PrimaryGradientButton,
  Shimmer,
  Toast,
} from "@obsidion/web-ds"
import {
  daiToShares,
  durationCopy,
  projectLumpSum,
  sharesToDai,
  type EarnCapabilities,
  type EarnMove,
  type EarnPreferences,
  type EarnQuote,
  type EarnService,
  type EarnStage,
  type EarnSummary,
} from "@obsidion/front-core"
import { amountBucket, fireEvent, lapTimer, type AnalyticsEvent } from "../../lib/analytics"
import { decimalInput, floorToCents, parseAmount, usdBalance } from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { Modal } from "../../ui/Modal"
import { formatPublicLimit } from "../limits/publicLimit"
import { OperationHandOff } from "../operations/OperationHandOff"
import { isFlowCancelled, useBusyLabel, type OperationFlow } from "../operations/operations"
import { useUserFlowActive } from "../provingGate"
import {
  parseUsdToAtomic,
  sharesLabel,
  usdAtomic,
  usdCompactAtomic,
  usdFigureAtomic,
} from "./earnFormat"
import { runExitToL2, runStake } from "./earnGateway"
import { useEarnQuote } from "./useEarnQuote"

const DAI_DECIMALS = 18
const DAI = 10n ** 18n
const HORIZONS = [1, 10, 30]
/** How long the progress toast floats after the sheet has gone. */
export const EARN_SENT_TOAST_MS = 4000

type MoveFlow = Extract<OperationFlow, "earn-stake" | "earn-exit">

/** The CTA's line while the port walks the pre-mine stages; the words are `WithdrawStage`'s. */
const STAGE_LINE: Readonly<Record<EarnStage, string>> = {
  building: "Preparing",
  proving: "Proving privately",
  submitting: "Sending on Aztec",
}

const FUNNEL: Readonly<Record<MoveFlow, { confirmed: AnalyticsEvent; submitted: AnalyticsEvent }>> =
  {
    "earn-stake": { confirmed: "earn_stake_confirmed", submitted: "earn_stake_submitted" },
    "earn-exit": { confirmed: "earn_exit_confirmed", submitted: "earn_exit_submitted" },
  }

/**
 * The allowance sheets' words (`allowanceView.ts` `sponsoredActionBlock`), rendered as their
 * `SponsoredActionNotice` does. Not imported: that module reads the allowance through the account
 * contexts, and here the answer is already on the quote.
 */
const SPONSORSHIP_EXHAUSTED = "No sponsored transactions left. This allowance does not renew."

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string
  /** Absent while a move is being sent: the record is seeded, so there is nothing to dismiss to. */
  onClose?: () => void
  children: ReactNode
}) {
  return (
    <Modal variant="bare" label={title} className="ww-earn-sheet" onClose={onClose}>
      <div className="ww-earn-sheet__head">
        {title}
        {onClose && (
          <button
            type="button"
            className="zkm-btn-reset ww-earn-sheet__close"
            aria-label="Close"
            onClick={onClose}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden
            >
              <path d="M2 2l10 10M12 2L2 12" />
            </svg>
          </button>
        )}
      </div>
      {children}
    </Modal>
  )
}

function Route({ from, to }: { from: string; to: string }) {
  return (
    <div className="ww-earn-sheet__route">
      <span>
        From
        <b>{from}</b>
      </span>
      <i aria-hidden>→</i>
      <span>
        To
        <b>{to}</b>
      </span>
    </div>
  )
}

/**
 * The big amount with quick-fill chips. `max` is the Max chip's figure as plain decimal text; the
 * chip is disabled until the caller knows it.
 */
function Amount({
  value,
  onChange,
  chips,
  max,
  maxPressed,
  onMax,
}: {
  value: string
  onChange: (text: string) => void
  chips: readonly number[]
  max?: string
  maxPressed: boolean
  onMax: () => void
}) {
  const parsed = parseAmount(value)
  // Grouped for reading; the stored text stays plain so the amount helpers can parse it.
  const [whole, fraction] = value.split(".")
  const shown =
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction === undefined ? "" : `.${fraction}`)
  return (
    <div className="ww-earn-sheet__amount">
      <label>
        $
        <input
          aria-label="Amount"
          inputMode="decimal"
          data-autofocus
          value={shown}
          style={{ "--chars": `${Math.max(shown.length, 1)}ch` } as CSSProperties}
          onChange={(e) => onChange(decimalInput(e.target.value.replace(/,/g, "")))}
        />
      </label>
      <div className="ww-earn-sheet__quick">
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            className="zkm-btn-reset ww-earn-chip"
            aria-pressed={!maxPressed && parsed === chip}
            onClick={() => onChange(String(chip))}
          >
            {usdCompactAtomic(BigInt(chip) * DAI)}
          </button>
        ))}
        <button
          type="button"
          className="zkm-btn-reset ww-earn-chip"
          aria-pressed={maxPressed}
          disabled={max === undefined}
          onClick={onMax}
        >
          Max
        </button>
      </div>
    </div>
  )
}

/** A quote figure; a shimmer holds its place while the read is out, a dash where none is typed. */
function Fact({
  label,
  value,
  pending,
}: {
  label: string
  value?: string | null
  pending: boolean
}) {
  return (
    <ConfirmationSheetDetailRow
      label={label}
      value={
        value ??
        (pending ? (
          <Shimmer>
            <span aria-busy="true">— —</span>
          </Shimmer>
        ) : (
          "—"
        ))
      }
    />
  )
}

/** Typed dollars as DAI base units, or null for anything empty, invalid or zero. */
function positiveAtomic(text: string): bigint | null {
  const atomic = parseUsdToAtomic(text)
  return atomic !== null && atomic > 0n ? atomic : null
}

/** `+$0.02` for growth, `$0.00` at par, `-$1.50` under water; the balance card's figure. */
function growthFigure(growthAtomic: bigint): string {
  return growthAtomic > 0n ? `+${usdAtomic(growthAtomic)}` : usdAtomic(growthAtomic)
}

/** "about an hour": the quote's duration in the helper's voice, the realistic one until then. */
function landsIn(quote: EarnQuote | null): string {
  return quote ? durationCopy(quote.expectedDurationMs).toLowerCase() : "about an hour"
}

/**
 * Which of the quote's checks failed, in the order the deposit and withdrawal sheets name theirs;
 * undefined when every check passed or the failure is the sponsorship (its own notice). A quote
 * that fails with nothing named still explains the disabled CTA.
 */
function limitProblem(quote: EarnQuote, verb: "Add" | "Withdraw"): string | undefined {
  const { limits } = quote
  if (limits.floor === "below") {
    return `${verb} at least ${usdFigureAtomic(limits.floorAtomic)} to cover the fee.`
  }
  if (limits.publicLimit === "over") return `Over the ${formatPublicLimit()} limit`
  if (limits.publicLimit === "valuation-unavailable") {
    return `Can't check this against the ${formatPublicLimit()} limit right now.`
  }
  if (limits.protocolCeiling === "over") return "Over what the rail can take in one move"
  if (limits.capacity?.status === "short") return "Waiting for network capacity"
  if (limits.capacity?.status === "unavailable") return "Can't check network capacity right now"
  if (!quote.ok && limits.sponsorship !== "exhausted") {
    return "This amount doesn't pass the rail's checks."
  }
  return undefined
}

/** The last defined value, held through the reads between, so the Max chip keeps its figure. */
function useLastKnown(value: bigint | undefined): bigint | undefined {
  const [known, setKnown] = useState(value)
  useEffect(() => {
    if (value !== undefined) setKnown(value)
  }, [value])
  return value ?? known
}

type Phase = "amount" | "working" | "sent"

/**
 * A sheet's send: the funnel events, the stage line, the proving-outcome hold and the hand-off.
 * `leave` runs once, from the hand-off or from a resolution that beats it (the instant mock), and
 * turns the sheet into its toast; the toast leaves on its own after {@link EARN_SENT_TOAST_MS}.
 * A cancel or a failure returns the sheet to its amount (the gateway has already reported it).
 */
function useMoveFlow(flow: MoveFlow, onClose: () => void) {
  const [phase, setPhase] = useState<Phase>("amount")
  const [stage, setStage] = useState<EarnStage>("building")
  const [toast, setToast] = useState("")
  const left = useRef(false)
  // The parent hands a fresh closure each tick; the toast timer must not restart on it.
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const outcome = useProvingOutcome(flow)

  const leave = useCallback(() => {
    if (left.current) return
    left.current = true
    outcome.finish()
    setPhase("sent")
  }, [outcome])

  useEffect(() => {
    if (phase !== "sent") return
    const timer = setTimeout(() => closeRef.current(), EARN_SENT_TOAST_MS)
    return () => clearTimeout(timer)
  }, [phase])

  const run = async (input: {
    /** DAI the move names, for the amount range only; never a figure. */
    amountAtomic: bigint
    toast: string
    submit: (onStage: (stage: EarnStage) => void) => Promise<EarnMove>
  }) => {
    const { confirmed, submitted } = FUNNEL[flow]
    const amount_bucket = amountBucket(input.amountAtomic, DAI_DECIMALS)
    fireEvent(confirmed, { flow, amount_bucket })
    outcome.start("building")
    setStage("building")
    setToast(input.toast)
    setPhase("working")
    const elapsed = lapTimer()
    try {
      await input.submit((next) => {
        outcome.updateStage(next)
        setStage(next)
      })
      // The move is recorded and the burn is on its way; confirm to here spans the pre-mine stages.
      fireEvent(submitted, { flow, amount_bucket, duration_ms: elapsed() })
      leave()
    } catch (e) {
      if (isFlowCancelled(e)) outcome.cancel()
      else outcome.finish()
      if (!left.current) setPhase("amount")
    }
  }

  return { phase, stage, toast, leave, run }
}

const TOAST_STYLE: CSSProperties = {
  position: "fixed",
  top: 16,
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 30,
}

/** What stands where the sheet was: the move is on the rail and the bell has it. */
function SentToast({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div className="ww-earn-sheet__toast" style={TOAST_STYLE} role="status">
      <Toast kind="progress" message={message} onDismiss={onDismiss} />
    </div>
  )
}

/** The stage line the hand-off draws under the sheet's body while the CTA spins. */
function StageLine({ stage }: { stage: EarnStage }) {
  return (
    <p className="ww-earn-sheet__note" role="status" data-testid="earn-stage">
      {STAGE_LINE[stage]}
    </p>
  )
}

export interface AddFundsSheetProps {
  service: EarnService
  summary: EarnSummary
  capabilities: EarnCapabilities
  /** `useBalance().walletBalance`, verbatim: the Route's Home figure and the shortfall check. */
  walletBalance: string
  /** `useBalance().balanceKnown`: a balance still loading flags nothing. Known unless said. */
  balanceKnown?: boolean
  preferences: EarnPreferences
  onPreference: (patch: Partial<EarnPreferences>) => void
  onClose: () => void
}

export function AddFundsSheet({
  service,
  summary,
  capabilities,
  walletBalance,
  balanceKnown = true,
  preferences,
  onPreference,
  onClose,
}: AddFundsSheetProps) {
  const [amount, setAmount] = useState("1000")
  const [maxPressed, setMaxPressed] = useState(false)
  // A saved top-up preselects Every month only where the rail can run one.
  const [monthly, setMonthly] = useState(
    capabilities.recurring && preferences.monthlyTopUpAtomic !== null,
  )
  const inputAtomic = positiveAtomic(amount)
  const parsed = parseAmount(amount)
  const { quote, pending, error: quoteError } = useEarnQuote(service, "stake", inputAtomic)
  const fees = quote?.fees
  // Home comes in as the display string the card shows; the check compares base units.
  const homeAtomic = balanceKnown ? parseUsdToAtomic(walletBalance) : null
  // Named ahead of the limit, as the withdraw modal does: over both, the balance is the reason.
  // Before the quote lands the input alone may already exceed Home.
  const overspent =
    inputAtomic !== null && homeAtomic !== null && inputAtomic + (fees?.total ?? 0n) > homeAtomic
  const problem = overspent
    ? "Home balance not enough"
    : quote
    ? limitProblem(quote, "Add")
    : quoteError
  const unsponsored = quote?.limits.sponsorship === "exhausted"
  const maxAtomic = useLastKnown(quote?.limits.maxAtomic)
  const maxText = maxAtomic === undefined ? undefined : floorToCents(maxAtomic, DAI_DECIMALS)
  const flow = useMoveFlow("earn-stake", onClose)
  const working = flow.phase === "working"
  const busy = useUserFlowActive() && !working
  const busyLabel = useBusyLabel()

  const confirm = () => {
    if (inputAtomic === null || !quote?.ok || overspent) return
    if (monthly && capabilities.recurring) onPreference({ monthlyTopUpAtomic: inputAtomic })
    void flow.run({
      amountAtomic: inputAtomic,
      toast: `Adding ${usdCompactAtomic(inputAtomic)} to Earn. Usually ${landsIn(quote)}.`,
      submit: (onStage) => runStake(service, inputAtomic, onStage),
    })
  }

  if (flow.phase === "sent") return <SentToast message={flow.toast} onDismiss={onClose} />

  const title =
    inputAtomic === null ? "Add funds to Earn" : `Add ${usdCompactAtomic(inputAtomic)} to Earn`
  return (
    <Sheet title="Add funds to Earn" onClose={working ? undefined : onClose}>
      <Route
        from={`Home · ${usdBalance(walletBalance)}`}
        to={`Earn · ${summary.apyLabel ?? "Rate unavailable"}`}
      />
      <div className="ww-earn-sheet__freq" role="group" aria-label="Frequency">
        <button
          type="button"
          className="zkm-btn-reset"
          aria-pressed={!monthly}
          onClick={() => setMonthly(false)}
        >
          One time
        </button>
        <button
          type="button"
          className="zkm-btn-reset"
          aria-pressed={monthly}
          disabled={!capabilities.recurring}
          title={capabilities.recurring ? undefined : "Coming soon"}
          onClick={() => setMonthly(true)}
        >
          Every month
          <small>auto top-up on the 1st</small>
          {!capabilities.recurring && <ComingSoonPill />}
        </button>
      </div>
      <Amount
        value={amount}
        onChange={(text) => {
          setAmount(text)
          setMaxPressed(false)
        }}
        chips={[100, 500, 1000]}
        max={maxText}
        maxPressed={maxPressed && amount === maxText}
        onMax={() => {
          if (maxText === undefined) return
          setAmount(maxText)
          setMaxPressed(true)
        }}
      />
      <div className="ww-earn-sheet__proj">
        {HORIZONS.map((years) => {
          const valid = inputAtomic !== null
          const total = valid ? projectLumpSum(parsed, years, summary.apy ?? 0) : 0
          return (
            <span key={years}>
              {years} {years === 1 ? "year" : "years"}
              <b>{usdBalance(String(total))}</b>
              <em>+{usdBalance(String(valid ? total - parsed : 0))}</em>
            </span>
          )
        })}
      </div>
      <div className="ww-earn-sheet__facts">
        <Fact
          label="Leaving Home fee"
          value={fees && `−${usdFigureAtomic(fees.exitTip + fees.exitCut)}`}
          pending={pending}
        />
        {(pending || fees?.arrivalFee !== undefined) && (
          <Fact
            label="Entering Earn fee"
            value={
              fees?.arrivalFee === undefined ? undefined : `−${usdFigureAtomic(fees.arrivalFee)}`
            }
            pending={pending}
          />
        )}
        <Fact
          label="You'll add"
          value={quote && `≈ ${usdAtomic(quote.netAtomic > 0n ? quote.netAtomic : 0n)}`}
          pending={pending}
        />
        <Fact
          label="Takes"
          value={quote && durationCopy(quote.expectedDurationMs)}
          pending={pending}
        />
      </div>
      {problem && (
        <p className="ww-earn-sheet__error" role="alert">
          {problem}
        </p>
      )}
      {unsponsored && (
        <p className="ww-allowance-notice" data-testid="sponsored-action-blocked">
          <span aria-hidden="true">⚠ </span>
          {SPONSORSHIP_EXHAUSTED}
        </p>
      )}
      {!service.capabilities.movesFunds && (
        <p className="ww-earn-sheet__note">Simulated move. Fees are placeholders.</p>
      )}
      <p className="ww-earn-sheet__note">
        Leaves Home now and lands in Earn in {landsIn(quote)}. Withdraw back to Home any time.
      </p>
      {working && (
        <OperationHandOff
          onLeave={flow.leave}
          renderWorking={() => <StageLine stage={flow.stage} />}
        />
      )}
      <PrimaryGradientButton
        title={busy ? busyLabel : title}
        testId="earn-stake-confirm"
        isDisabled={!quote?.ok || overspent || busy}
        isLoading={working}
        onClick={confirm}
        style={{ width: "100%" }}
      />
    </Sheet>
  )
}

export interface WithdrawSheetProps {
  service: EarnService
  summary: EarnSummary
  /** `useBalance().walletBalance`, verbatim, for the Route's Home figure. */
  walletBalance: string
  onClose: () => void
}

export function WithdrawSheet({ service, summary, walletBalance, onClose }: WithdrawSheetProps) {
  // The position is read here rather than passed: the token, the shares and today's price are the
  // sheet's inputs, and a re-read while it is open must reach the shares figure.
  const subscribe = useCallback((listener: () => void) => service.subscribe(listener), [service])
  const getSnapshot = useCallback(() => service.getSnapshot(), [service])
  const { position } = useSyncExternalStore(subscribe, getSnapshot)
  const heldShares = position?.sharesAtomic ?? 0n
  const price = position?.sharePriceAtomic ?? 0n

  // Max is all shares, capped by the quote's ceiling, so dust never stays behind; a typed figure
  // is dollars turned into shares at today's price, hence the ≈ on every share figure.
  const [amount, setAmount] = useState(() =>
    position ? floorToCents(position.valueAtomic, DAI_DECIMALS) : "",
  )
  const [useMax, setUseMax] = useState(true)
  const typedAtomic = positiveAtomic(amount)
  const [capAtomic, setCap] = useState<bigint | undefined>()
  const maxShares = capAtomic !== undefined && capAtomic < heldShares ? capAtomic : heldShares
  const sharesAtomic = useMax
    ? maxShares > 0n
      ? maxShares
      : null
    : typedAtomic !== null && price > 0n
    ? daiToShares(typedAtomic, price)
    : null
  const { quote, pending, error: quoteError } = useEarnQuote(service, "exit-l2", sharesAtomic)
  useEffect(() => {
    if (quote?.limits.maxAtomic !== undefined) setCap(quote.limits.maxAtomic)
  }, [quote])
  const fees = quote?.fees
  const daiAtomic = useMax ? sharesToDai(maxShares, price) : typedAtomic
  const maxText = floorToCents(sharesToDai(maxShares, price), DAI_DECIMALS)
  const overspent = sharesAtomic !== null && sharesAtomic > heldShares
  const problem = overspent
    ? "Earn balance not enough"
    : quote
    ? limitProblem(quote, "Withdraw")
    : quoteError
  const unsponsored = quote?.limits.sponsorship === "exhausted"
  const flow = useMoveFlow("earn-exit", onClose)
  const working = flow.phase === "working"
  const busy = useUserFlowActive() && !working
  const busyLabel = useBusyLabel()

  const confirm = () => {
    if (sharesAtomic === null || daiAtomic === null || !quote?.ok || overspent) return
    void flow.run({
      amountAtomic: daiAtomic,
      toast: `Withdrawing ${usdCompactAtomic(daiAtomic)} from Earn. Usually ${landsIn(quote)}.`,
      submit: (onStage) => runExitToL2(service, sharesAtomic, onStage),
    })
  }

  if (flow.phase === "sent") return <SentToast message={flow.toast} onDismiss={onClose} />

  const title =
    daiAtomic === null ? "Withdraw to Home" : `Withdraw ${usdCompactAtomic(daiAtomic)} to Home`
  return (
    <Sheet title="Withdraw to Home" onClose={working ? undefined : onClose}>
      <Route
        from={`Earn · ${usdAtomic(summary.valueAtomic)}`}
        to={`Home · ${usdBalance(walletBalance)}`}
      />
      <Amount
        value={amount}
        onChange={(text) => {
          setAmount(text)
          setUseMax(false)
        }}
        chips={[100, 500]}
        max={position ? maxText : undefined}
        maxPressed={useMax}
        onMax={() => {
          setAmount(maxText)
          setUseMax(true)
        }}
      />
      {summary.growthAtomic !== null && (
        <div className="ww-earn-sheet__earned">
          Growth since you added funds
          <b data-positive={summary.growthAtomic > 0n || undefined}>
            {growthFigure(summary.growthAtomic)}
          </b>
        </div>
      )}
      <div className="ww-earn-sheet__facts">
        <Fact
          label="Token"
          value={
            position && sharesAtomic !== null
              ? `≈ ${sharesLabel(sharesAtomic, position.token)}`
              : undefined
          }
          pending={false}
        />
        <Fact
          label="Leaving Earn fee"
          value={fees && `−${usdFigureAtomic(fees.exitTip + fees.exitCut)}`}
          pending={pending}
        />
        {(pending || fees?.arrivalFee !== undefined) && (
          <Fact
            label="Entering Home fee"
            value={
              fees?.arrivalFee === undefined ? undefined : `−${usdFigureAtomic(fees.arrivalFee)}`
            }
            pending={pending}
          />
        )}
        <Fact
          label="You'll receive"
          value={quote && `≈ ${usdAtomic(quote.netAtomic > 0n ? quote.netAtomic : 0n)}`}
          pending={pending}
        />
        <Fact
          label="Takes"
          value={quote && durationCopy(quote.expectedDurationMs)}
          pending={pending}
        />
      </div>
      {problem && (
        <p className="ww-earn-sheet__error" role="alert">
          {problem}
        </p>
      )}
      {unsponsored && (
        <p className="ww-allowance-notice" data-testid="sponsored-action-blocked">
          <span aria-hidden="true">⚠ </span>
          {SPONSORSHIP_EXHAUSTED}
        </p>
      )}
      {!service.capabilities.movesFunds && (
        <p className="ww-earn-sheet__note">Simulated move. Fees are placeholders.</p>
      )}
      <p className="ww-earn-sheet__note">Lands in Home in {landsIn(quote)}.</p>
      {working && (
        <OperationHandOff
          onLeave={flow.leave}
          renderWorking={() => <StageLine stage={flow.stage} />}
        />
      )}
      <PrimaryGradientButton
        title={busy ? busyLabel : title}
        testId="earn-exit-confirm"
        isDisabled={!quote?.ok || overspent || busy}
        isLoading={working}
        onClick={confirm}
        style={{ width: "100%" }}
      />
    </Sheet>
  )
}

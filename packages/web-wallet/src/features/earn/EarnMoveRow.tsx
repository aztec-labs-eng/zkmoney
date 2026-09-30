/**
 * One history row per Earn move: which transfer it is, the amount from Earn's side and, while the
 * move is still on its way, the phase pill, a subline that says what is being waited on, the
 * ladder of rungs it climbs and the exits it may offer. Everything derived arrives through the
 * `EarnMoveView`; the row keeps no clock of its own. A finished move reads as the Figma's rows do:
 * title, route, amount, timestamp.
 */
import { StatusBadge, type StatusBadgeStyle } from "@obsidion/web-ds"
import {
  EARN_DELAYED_SUBLINE,
  EARN_RECOVER_NOTE,
  EARN_TERMINAL_PHASES,
  earnPhaseCopy,
  earnSteps,
  sharesToDai,
  type EarnMove,
  type EarnMoveExit,
  type EarnMovePhase,
  type EarnMoveView,
} from "@obsidion/front-core"
import { rowTimestamp, shortAddr } from "../../ui/format"
import { sharesLabel, usdAtomic } from "./earnFormat"

type ExitKind = EarnMoveExit["kind"]

/** Button order under a row: the check first, then the self-submits, the last resort last. */
const EXIT_ORDER: readonly ExitKind[] = ["check-again", "finalize", "sweep", "recover", "raw-susds"]

const EXIT_TITLE: Readonly<Record<ExitKind, string>> = {
  "check-again": "Check again",
  "finalize": "Finalize manually",
  "sweep": "Sweep manually",
  "recover": "Recover",
  "raw-susds": "Receive sUSDS instead",
}

/** Exits wired today. The rest render disabled until the exit sheet lands. */
const LIVE_EXITS: ReadonlySet<ExitKind> = new Set<ExitKind>(["check-again"])

/** Phases whose pill is not the in-flight orange. */
const BADGE_STYLE: Readonly<Partial<Record<EarnMovePhase, StatusBadgeStyle>>> = {
  recoverable: "failed",
  failed: "failed",
  recovered: "cancelled",
}

export interface EarnMoveRowProps {
  view: EarnMoveView
  onCheckAgain: (moveId: string) => void
  /** A self-submit or recovery the user picked. Nothing reaches it until those exits go live. */
  onExit?: (moveId: string, exit: EarnMoveExit) => void
}

function headingFor(move: EarnMove): { title: string; subtitle: string } {
  switch (move.kind) {
    case "stake":
      return { title: "Balance transfer", subtitle: "Home → Earn" }
    case "exit-l2":
      return { title: "Balance transfer", subtitle: "Earn → Home" }
    case "exit-l1":
      return {
        title: "Withdrawal",
        subtitle: move.recipient ? shortAddr(move.recipient) : "Ethereum address",
      }
  }
}

/**
 * Earn's side of the move: a stake credits it, an exit debits it. An exit's dollar figure is the
 * quote's until the chain events settle it, so it reads `≈` until then; with no figure at all the
 * shares stand in, in their own units.
 */
function amountFor(move: EarnMove): { text: string; credit: boolean } {
  if (move.kind === "stake") return { text: `+${usdAtomic(move.inputAtomic)}`, credit: true }
  const { arrival } = move
  const price = arrival?.sharePriceAtomic
  const dai =
    arrival?.daiNetAtomic ??
    (price === undefined ? undefined : sharesToDai(move.inputAtomic, price))
  if (dai === undefined) {
    const token = { l2Address: "", symbol: move.inputSymbol, decimals: move.inputDecimals }
    return { text: `−${sharesLabel(move.inputAtomic, token)}`, credit: false }
  }
  const figure = `−${usdAtomic(dai)}`
  return { text: arrival?.settled ? figure : `≈ ${figure}`, credit: false }
}

/**
 * The pill, where the row wears one: every phase still in flight and the outcomes that need a
 * look. A move that landed carries none, as the Figma's finished rows have it.
 */
function badgeFor(
  phase: EarnMovePhase,
  pill: string | undefined,
): { label: string; style: StatusBadgeStyle } | undefined {
  if (!pill || phase === "claimed" || phase === "paid") return undefined
  return { label: pill, style: BADGE_STYLE[phase] ?? "pending" }
}

export function EarnMoveRow({ view, onCheckAgain, onExit }: EarnMoveRowProps) {
  const { move } = view
  const copy = earnPhaseCopy(move.kind, move.phase)
  const pending = !EARN_TERMINAL_PHASES.has(move.phase)
  const { title, subtitle } = headingFor(move)
  const amount = amountFor(move)
  const badge = badgeFor(move.phase, copy.pill)
  const subline = !pending
    ? rowTimestamp(move.endTime ?? move.startTime)
    : view.delayed
    ? EARN_DELAYED_SUBLINE
    : (move.stage === "proving" && copy.proving) || copy.status
  const steps = earnSteps(move.kind)
  const exits = EXIT_ORDER.flatMap((kind) => view.exits.filter((exit) => exit.kind === kind))
  return (
    <div className="ww-earn-row" data-pending={pending || undefined} data-phase={move.phase}>
      <span className="ww-earn-row__who">
        <span className="ww-earn-row__avatar" aria-hidden>
          E
        </span>
        <span className="ww-earn-row__text">
          <b>{title}</b>
          <span>{subtitle}</span>
        </span>
      </span>
      <span className="ww-earn-row__amount">
        <b data-positive={amount.credit || undefined}>{amount.text}</b>
        {badge && <StatusBadge label={badge.label} badgeStyle={badge.style} />}
        <span className="ww-earn-row__subline">{subline}</span>
      </span>
      {pending && (
        <ol className="ww-earn-row__ladder" aria-label="Progress">
          {steps.map((step, i) => (
            <li
              key={step.phase}
              data-state={i < view.stepIndex ? "done" : i === view.stepIndex ? "current" : "todo"}
              aria-current={i === view.stepIndex ? "step" : undefined}
            >
              {step.label}
            </li>
          ))}
        </ol>
      )}
      {exits.length > 0 && (
        <div className="ww-earn-row__exits zkm-activity-row__actions">
          {exits.map((exit) => {
            const live = LIVE_EXITS.has(exit.kind)
            const tone = exit.kind === "check-again" ? "neutral" : "gradient"
            return (
              <button
                key={exit.kind}
                type="button"
                className={`zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--${tone}`}
                disabled={!live}
                title={
                  exit.kind === "recover" ? EARN_RECOVER_NOTE : live ? undefined : "Coming soon"
                }
                onClick={() =>
                  exit.kind === "check-again" ? onCheckAgain(move.id) : onExit?.(move.id, exit)
                }
              >
                {EXIT_TITLE[exit.kind]}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

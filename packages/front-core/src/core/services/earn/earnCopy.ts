/**
 * The words a user sees for each Earn move phase, in one table per kind that every surface reads:
 * the activity pill, the row subline, the detail sheet status and the note that says where the
 * amount sits. The tables are partial: an exit to Ethereum has no deposit-half rows and a stake is
 * never `paid`, so an impossible pair throws rather than showing a wrong word. From the burn
 * landing on Aztec until the funds reach Ethereum the user sees one state, "Releasing to
 * Ethereum", as `WITHDRAWAL_PHASE_COPY` does: the proof on Ethereum is never called "proven" or
 * "finalized", words that read as the proof the device makes.
 */
import { EARN_PHASES_BY_KIND, type EarnMoveKind, type EarnMovePhase } from "./types"

export interface EarnPhaseCopy {
  /** Activity pill. Undefined where the row carries no status. */
  pill?: string
  /** Detail sheet status line; the row subline while the move is on time. */
  status: string
  /** Stage line while `submitting` with stage `proving`. */
  proving?: string
  /** Detail note: where the amount is and what is being waited on. A complete sentence. */
  note: string
  /** Note once `delayed`; undefined where nothing changes. */
  delayedNote?: string
  /** "usually about 15 minutes"; undefined on terminal phases. */
  expected?: string
}

/** What a row still waiting on a relayer or a finalizer says in the timestamp slot. */
export const EARN_DELAYED_SUBLINE = "Taking longer than usual"

/**
 * Beside Recover. Never "back to Home": recovery pays out on Ethereum, it does not undo the
 * move.
 */
export const EARN_RECOVER_NOTE = "Recovery sends the DAI to an Ethereum address you choose."

const ABOUT_A_MINUTE = "usually about a minute"
const ABOUT_15_MINUTES = "usually about 15 minutes"
const ABOUT_40_MINUTES = "usually about 40 minutes"

const SUBMITTING = "Waiting for Aztec confirmation"
const PROVING = "Proving privately"
const RELEASING = "Releasing to Ethereum"

const ACCEPTED_NOTE = "Ethereum has accepted the move. Waiting for a relayer to send the funds on."
const SEND_IT_YOURSELF = "It's taking longer than usual, so you can send that transaction yourself."
const RUN_IT_YOURSELF = "It's taking longer than usual, so you can run the conversion yourself."
const STAKE_CONVERTING_NOTE =
  "The funds have reached Ethereum. Waiting for a relayer to convert them and send them to Earn."
const EXIT_L2_CONVERTING_NOTE =
  "The funds have reached Ethereum. Waiting for a relayer to deposit them back into Home."

/** Identical for every kind: the wait on Ethereum does not depend on where the funds are going. */
const ACCEPTED: EarnPhaseCopy = {
  pill: "Moving",
  status: RELEASING,
  note: ACCEPTED_NOTE,
  delayedNote: SEND_IT_YOURSELF,
  expected: ABOUT_15_MINUTES,
}

const NEEDS_RECOVERY = { pill: "Needs recovery", status: "Needs recovery" }
const RECOVERED: EarnPhaseCopy = {
  pill: "Recovered",
  status: "Recovered",
  note: "The DAI was sent to the Ethereum address you chose.",
}
const FAILED = { pill: "Failed", status: "Failed" }

const STAKE_RELEASING: EarnPhaseCopy = {
  pill: "Moving",
  status: RELEASING,
  note: "The amount has left Home and is not yet in Earn.",
  expected: ABOUT_40_MINUTES,
}

const STAKE_CONVERTING: EarnPhaseCopy = {
  pill: "Moving",
  status: "Converting to savings",
  note: STAKE_CONVERTING_NOTE,
  delayedNote: RUN_IT_YOURSELF,
  expected: ABOUT_A_MINUTE,
}

/** Home → Earn. */
const STAKE: Partial<Record<EarnMovePhase, EarnPhaseCopy>> = {
  submitting: {
    pill: "Pending",
    status: SUBMITTING,
    proving: PROVING,
    note: "The amount is still in Home.",
    expected: ABOUT_A_MINUTE,
  },
  l2_mined: STAKE_RELEASING,
  awaiting_proven: STAKE_RELEASING,
  finalizing_l1: ACCEPTED,
  released: STAKE_CONVERTING,
  executingEscrow: STAKE_CONVERTING,
  pendingClaim: {
    pill: "Crediting",
    status: "Crediting to Earn",
    note: "The funds have reached Aztec. Waiting for the claim that adds them to Earn.",
    expected: ABOUT_A_MINUTE,
  },
  claimed: { pill: "Added", status: "Added to Earn", note: "The amount is in Earn." },
  recoverable: {
    ...NEEDS_RECOVERY,
    note: "The funds are held on Ethereum and can't be sent on to Earn.",
  },
  recovered: RECOVERED,
  failed: { ...FAILED, note: "The move didn't go through. The amount is still in Home." },
}

const EXIT_L2_RELEASING: EarnPhaseCopy = {
  pill: "Moving",
  status: RELEASING,
  note: "The amount has left Earn and is not yet in Home.",
  expected: ABOUT_40_MINUTES,
}

const EXIT_L2_CONVERTING: EarnPhaseCopy = {
  pill: "Moving",
  status: "Returning to Home",
  note: EXIT_L2_CONVERTING_NOTE,
  delayedNote: RUN_IT_YOURSELF,
  expected: ABOUT_A_MINUTE,
}

/** Earn → Home. */
const EXIT_L2: Partial<Record<EarnMovePhase, EarnPhaseCopy>> = {
  submitting: {
    pill: "Pending",
    status: SUBMITTING,
    proving: PROVING,
    note: "The amount is still in Earn.",
    expected: ABOUT_A_MINUTE,
  },
  l2_mined: EXIT_L2_RELEASING,
  awaiting_proven: EXIT_L2_RELEASING,
  finalizing_l1: ACCEPTED,
  released: EXIT_L2_CONVERTING,
  executingEscrow: EXIT_L2_CONVERTING,
  pendingClaim: {
    pill: "Crediting",
    status: "Crediting to Home",
    note: "The funds have reached Aztec. Waiting for the claim that returns them to Home.",
    expected: ABOUT_A_MINUTE,
  },
  claimed: { pill: "Done", status: "Back in Home", note: "The amount is in Home." },
  recoverable: {
    ...NEEDS_RECOVERY,
    note: "The funds are held on Ethereum and can't be sent on to Home.",
  },
  recovered: RECOVERED,
  failed: { ...FAILED, note: "The move didn't go through. The amount is still in Earn." },
}

const EXIT_L1_RELEASING: EarnPhaseCopy = {
  pill: "Moving",
  status: RELEASING,
  note: "The amount has left Earn and is not yet at the address you chose.",
  expected: ABOUT_40_MINUTES,
}

/** Earn → an Ethereum address, paid in DAI. Ends at `paid`: there is no claim to credit. */
const EXIT_L1: Partial<Record<EarnMovePhase, EarnPhaseCopy>> = {
  submitting: {
    pill: "Pending",
    status: SUBMITTING,
    proving: PROVING,
    note: "The amount is still in Earn.",
    expected: ABOUT_A_MINUTE,
  },
  l2_mined: EXIT_L1_RELEASING,
  awaiting_proven: EXIT_L1_RELEASING,
  finalizing_l1: ACCEPTED,
  paid: { pill: "Paid", status: "Paid", note: "DAI was sent to the address you chose." },
  failed: { ...FAILED, note: "The move didn't go through. The amount is still in Earn." },
}

const COPY: Readonly<Record<EarnMoveKind, Partial<Record<EarnMovePhase, EarnPhaseCopy>>>> = {
  "stake": STAKE,
  "exit-l2": EXIT_L2,
  "exit-l1": EXIT_L1,
}

/** Throws on a pair `EARN_PHASES_BY_KIND` rules out: a caller holding one has a corrupt move. */
export function earnPhaseCopy(kind: EarnMoveKind, phase: EarnMovePhase): EarnPhaseCopy {
  const copy = EARN_PHASES_BY_KIND[kind].includes(phase) ? COPY[kind][phase] : undefined
  if (!copy) throw new Error(`Earn copy: no ${kind} move is ever ${phase}`)
  return copy
}

const MINUTE_MS = 60 * 1000

/** < 2 min "About a minute", < 20 min "About {n} minutes", else "About an hour". */
export function durationCopy(ms: number): string {
  if (ms < 2 * MINUTE_MS) return "About a minute"
  if (ms < 20 * MINUTE_MS) return `About ${Math.round(ms / MINUTE_MS)} minutes`
  return "About an hour"
}

/** "5.5% APY" from a yearly fraction, one decimal as the pill shows it. */
export function apyLabel(apy: number): string {
  return `${(apy * 100).toFixed(1)}% APY`
}

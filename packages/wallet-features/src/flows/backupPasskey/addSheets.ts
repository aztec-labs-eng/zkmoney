import {
  backupFundingQuote,
  untippedFunding,
  type BackupFundingQuote,
  type BackupRotationPlan,
} from "@obsidion/front-core/headless"
import { addCost, type AddCost } from "../../backupPasskey/backupCost"
import approveCopy from "../../backupPasskey/screens/ApproveScreen/ApproveScreen.copy"
import doneCopy from "../../backupPasskey/screens/DoneScreen/DoneScreen.copy"
import { savedLine } from "./addTracker"
import type { BackupKey, BackupSaved, BackupScreen } from "./backupScreen"

type Approve = Extract<BackupScreen, { id: "approve" }>
type Done = Extract<BackupScreen, { id: "done" }>

/** B6's facts: the backup being added and the passkey that approves it. */
export interface SignFacts {
  securityKey: boolean
  /** Where the backup is saved; a fresh attempt says it was saved just now instead. */
  savedDetail: string | undefined
  /** The approving passkey, by the manager the browser's prompt names, else its own name. */
  signer: string | undefined
}

export function signFacts(screen: Approve): SignFacts {
  const securityKey = screen.savedIn !== undefined && "securityKey" in screen.savedIn
  return {
    securityKey,
    // A resumed attempt says where the backup is, not when it was saved.
    savedDetail: screen.savedJustNow ? approveCopy.saved : savedLine(screen.savedIn),
    // The browser's prompt names the manager, so the sheet does too.
    signer: screen.approverManager ?? screen.approver,
  }
}

/**
 * The tip B8 prices. A sheet opened while a send is out has no choice of its own, so it takes the
 * tip that send's plan saved; otherwise the speed `chosen`.
 */
export const pricedTip = ({
  sending,
  chose,
  plan,
  chosen,
}: {
  sending: boolean
  /** This sheet priced the send itself. */
  chose: boolean
  plan: Pick<BackupRotationPlan, "proverTip">
  chosen: bigint
}): bigint => (sending && !chose ? BigInt(plan.proverTip ?? 0) : chosen)

/**
 * What the add costs at `proverTip`, its quote, and the funding that carries it. The tip rides in
 * the withdrawal, and a plan saved by a send that never went out carries that send's tip, so the
 * price starts from the untipped funding.
 */
export function payFigures(
  plan: BackupRotationPlan,
  proverTip: bigint,
): { funding: bigint; quote: BackupFundingQuote; cost: AddCost } {
  const funding = untippedFunding(plan) + proverTip
  const quote = backupFundingQuote({ ...plan, fundingAmount: funding.toString() })
  return { funding, quote, cost: addCost(quote) }
}

/** One key A7 lists. */
export interface DoneKey {
  key: string
  name: string
  detail: string
  securityKey?: true
}

const ROLE = {
  "sign-up": doneCopy.signUp,
  "backup": doneCopy.backup,
  "unknown": doneCopy.other,
} as const

/** Where the key lives, as the browser's prompt names it; its own name where no manager is known. */
const keyDetail = ({ name, provider }: Pick<BackupKey, "name" | "provider">) =>
  provider || name || doneCopy.unnamed

const savedDetail = (saved?: BackupSaved) =>
  !saved ? doneCopy.added : "securityKey" in saved ? doneCopy.securityKey : saved.manager

/** A7's keys: the key read's, or the sign-up key alone, and the backup the read predates. */
export function doneKeys({ keys, unlisted }: Done): DoneKey[] {
  const listed: DoneKey[] =
    keys.length === 0
      ? [{ key: "sign-up", name: doneCopy.signUp, detail: doneCopy.first }]
      : keys.map((key) => ({ key: key.pubkeyHex, name: ROLE[key.role], detail: keyDetail(key) }))
  if (!unlisted) return listed
  const onKey = unlisted.savedIn !== undefined && "securityKey" in unlisted.savedIn
  return [
    ...listed,
    {
      key: "unlisted",
      name: doneCopy.backup,
      detail: savedDetail(unlisted.savedIn),
      ...(onKey && { securityKey: true as const }),
    },
  ]
}

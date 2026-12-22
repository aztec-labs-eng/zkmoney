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

export interface SignFacts {
  securityKey: boolean
  savedDetail: string | undefined
  signer: string | undefined
}

export function signFacts(screen: Approve): SignFacts {
  const securityKey = screen.savedIn !== undefined && "securityKey" in screen.savedIn
  return {
    securityKey,
    savedDetail: screen.savedJustNow ? approveCopy.saved : savedLine(screen.savedIn),
    signer: screen.approverManager ?? screen.approver,
  }
}

export const pricedTip = ({
  sending,
  chose,
  plan,
  chosen,
}: {
  sending: boolean
  chose: boolean
  plan: Pick<BackupRotationPlan, "proverTip">
  chosen: bigint
}): bigint => (sending && !chose ? BigInt(plan.proverTip ?? 0) : chosen)

export function payFigures(
  plan: BackupRotationPlan,
  proverTip: bigint,
): { funding: bigint; quote: BackupFundingQuote; cost: AddCost } {
  const funding = untippedFunding(plan) + proverTip
  const quote = backupFundingQuote({ ...plan, fundingAmount: funding.toString() })
  return { funding, quote, cost: addCost(quote) }
}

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

const keyDetail = ({ name, provider }: Pick<BackupKey, "name" | "provider">) =>
  provider || name || doneCopy.unnamed

const savedDetail = (saved?: BackupSaved) =>
  !saved ? doneCopy.added : "securityKey" in saved ? doneCopy.securityKey : saved.manager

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

/**
 * Change tag, for a settled identity (ZKM-1480): the funding guard, then the new account and its
 * claim (the first passkey prompt), then the funding batch (the second), then the switch. A stop
 * after the claim and before the batch leaves the new tag an unpaid registration the Enter screen
 * offers. Once the batch mines the switch goes ahead.
 */
import type { RegistrationSchedule } from "@obsidion/core/types"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import type { TagChangeAccount } from "./tagChange"
import {
  reportTagChangeAbandoned,
  reportTagChangeFunded,
  type TagChangeReason,
} from "./tagChangeFunnel"

export interface TagChangeSteps {
  /** The funding guard's copy, or undefined. Reads only. */
  refusal: () => Promise<string | undefined>
  mint: () => Promise<TagChangeAccount>
  fund: (account: TagChangeAccount, schedule: RegistrationSchedule) => Promise<{ mined: boolean }>
  switchTo: (account: TagChangeAccount) => Promise<void>
}

export const noScheduleCopy = (tag: string) => `@${tag} came back without a price.`

export const unminedCopy = (tag: string) => `The move to @${tag} is still confirming.`

const REASONS: Array<[string, TagChangeReason]> = [
  ["Wait for", "records_pending"],
  ["Cancel your open", "records_pending"],
  ["Move your savings", "savings_held"],
  ["Your balance doesn't cover", "balance_short"],
  ["No sponsored transactions", "allowance_short"],
]

export function tagChangeReason(err: unknown): TagChangeReason {
  if (isPasskeyCancelled(err)) return "passkey_refused"
  const message = err instanceof Error ? err.message : String(err)
  return REASONS.find(([prefix]) => message.startsWith(prefix))?.[1] ?? "failed"
}

/** The guard's refusal, or undefined once the switch ran. Every other stop throws. */
export async function runTagChange(
  tag: string,
  confirmedAt: number,
  steps: TagChangeSteps,
): Promise<string | undefined> {
  const refusal = await steps.refusal()
  if (refusal) {
    reportTagChangeAbandoned("confirm", tagChangeReason(new Error(refusal)))
    return refusal
  }

  let account: TagChangeAccount
  try {
    account = await steps.mint()
  } catch (err) {
    reportTagChangeAbandoned("account", tagChangeReason(err))
    throw err
  }

  try {
    if (!account.schedule) throw new Error(noScheduleCopy(tag))
    const { mined } = await steps.fund(account, account.schedule)
    if (!mined) throw new Error(unminedCopy(tag))
  } catch (err) {
    reportTagChangeAbandoned("funding", tagChangeReason(err))
    throw err
  }
  reportTagChangeFunded(tag, Date.now() - confirmedAt)

  await steps.switchTo(account)
  return undefined
}

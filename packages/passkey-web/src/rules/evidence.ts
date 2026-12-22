import type { PrfSlot } from "@obsidion/core/types"
import type { PasskeyAttachment } from "../ceremony/passkeyCeremony.js"
import type { LocalManager } from "./laptopCreation.js"
import type { OsFamily } from "../browser/userAgentInfo.js"
import { deviceBound, noPrf, singleSalt } from "../refusals/passkeyErrors.js"
import { slotForAttachment } from "./slotRule.js"

export type Evidence = {
  backupEligible?: boolean
  prfFirst?: Uint8Array
  prfSecond?: Uint8Array
  authenticatorAttachment?: PasskeyAttachment
}

export const evidenceOf = (r: Evidence): Evidence => ({
  backupEligible: r.backupEligible,
  prfFirst: r.prfFirst,
  prfSecond: r.prfSecond,
  authenticatorAttachment: r.authenticatorAttachment,
})

export const prfOf = (e: Evidence, slot: PrfSlot): Uint8Array | undefined =>
  slot === "first" ? e.prfFirst : e.prfSecond

export const isComplete = (e: Evidence, slot: PrfSlot): boolean =>
  e.backupEligible !== undefined && prfOf(e, slot) !== undefined

function checkBackup(
  evidence: Evidence,
  exempt: boolean,
  localManagers?: readonly LocalManager[],
): void {
  if (evidence.backupEligible === true) return
  if (evidence.backupEligible === false && exempt) return
  throw deviceBound({ localManagers })
}

export function prfOutputFor(
  evidence: Evidence,
  slot: PrfSlot,
  deviceBound = false,
  localManagers?: readonly LocalManager[],
): Uint8Array {
  checkBackup(evidence, deviceBound, localManagers)
  const prfOutput = prfOf(evidence, slot)
  if (!prfOutput) {
    const other = slot === "first" ? evidence.prfSecond : evidence.prfFirst
    throw other ? singleSalt({ localManagers }) : noPrf({ localManagers })
  }
  return prfOutput
}

export type PrfCandidates = { first?: Uint8Array; second?: Uint8Array }

const validSlot = (out: Uint8Array | undefined): Uint8Array | undefined =>
  out && out.length === 32 ? out : undefined

export function prfOutputsOf(assertion: Evidence): PrfCandidates {
  const outputs: PrfCandidates = {}
  const first = validSlot(assertion.prfFirst)
  if (first) outputs.first = first
  const second = validSlot(assertion.prfSecond)
  if (second) outputs.second = second
  return outputs
}

export function candidatesFrom(assertion: Evidence, osFamily?: OsFamily): PrfCandidates {
  checkBackup(
    assertion,
    assertion.authenticatorAttachment === "cross-platform" || osFamily === "windows",
  )
  const candidates = prfOutputsOf(assertion)
  if (!candidates.first && !candidates.second) {
    throw noPrf(osFamily === "ios" ? { signInOnIos: true } : {})
  }
  return candidates
}

export const preferredSlot = (
  attachment: PasskeyAttachment | undefined,
  recordSlot?: PrfSlot,
): PrfSlot => recordSlot ?? (attachment ? slotForAttachment(attachment) : "first")

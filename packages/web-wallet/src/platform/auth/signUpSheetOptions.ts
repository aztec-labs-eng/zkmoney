import type { PhoneReach } from "./passkey/browser/passkeyCapabilities"
import { currentUserAgentInfoSync } from "./passkey/browser/userAgentInfo"
import { keptPasskeyApiFor } from "./passkey/ceremony/nativeLock"
import { passkeyExtensionFor } from "./passkey/ceremony/passkeyCeremony"
import {
  type SheetReopen,
  type SignUpChoice,
  type SignUpOptions,
  ignoresHintsFor,
  signUpOptionsFor,
} from "./passkey/options/signUpOptions"
import type { LaptopCreation } from "./passkey/rules/laptopCreation"
import { localRefusalsOverLimit } from "./localRefusals"

/**
 * The laptop sign-up sheet's options for what the probes said, with this page's own reads taken
 * now. The sheet and the gate's check of an earlier pick both ask here, so they never disagree; the
 * gate checks only a payment link's pick, whose sheet has no phone link.
 */
export function signUpSheetOptions(input: {
  creation: LaptopCreation
  reach: PhoneReach
  preferred?: SignUpChoice
  reopened?: SheetReopen
  /** The device's `localRefusals`. */
  refusals: number
  /** Whether the front lets the account add a backup passkey once it is in. */
  backupAddable: boolean
  /** The sheet can hand the sign-up to the phone by a link. */
  phoneLink: boolean
}): SignUpOptions {
  const extension = passkeyExtensionFor()
  const ua = currentUserAgentInfoSync()
  const { refusals, ...probed } = input
  return signUpOptionsFor({
    ...probed,
    extension,
    protonKept: keptPasskeyApiFor("create") !== undefined,
    refusedOften: localRefusalsOverLimit(extension !== "none", refusals),
    ignoresHints: ignoresHintsFor(ua),
    os: ua.osFamily,
  })
}

/** What a sign-in, a phone, or a failed probe says about this laptop creating: it doesn't. */
export const PHONE_CREATION: LaptopCreation = { local: false, chromeTip: false }

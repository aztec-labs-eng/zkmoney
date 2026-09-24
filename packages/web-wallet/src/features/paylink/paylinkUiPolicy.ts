/**
 * The wallet's one answer to "may this email paylink action run?" — for the create, share, claim
 * and link-funded signup surfaces and for the web action boundaries under them. A refusal fires
 * before any side effect: no OAuth popup, proof-cache read, ticket redemption, account creation
 * or transaction. Reads (`decodeLink`, `viewLink`, `watchLink`), history and the creator's
 * refund stay outside this policy.
 *
 * Flavor comes from the decoded link (`paylinkType`) or the normalized history row (`flavor`),
 * never from the stored action names: direct links also write `Pay To Email` and
 * `payToEmailSecret`.
 */
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { decodePaylinkInline } from "@obsidion/sdk"
import { emailPaylinksEnabled } from "../../config/features"

/** Copy for a recipient who opened an email link. */
export const EMAIL_PAYLINK_UNAVAILABLE_TITLE = "Email paylinks are unavailable"
export const EMAIL_PAYLINK_UNAVAILABLE_MESSAGE =
  "Email paylinks are unavailable. This link cannot be claimed in this wallet. Contact the sender."
/** Copy for the sender's own email link in history. */
export const EMAIL_PAYLINK_SENDER_NOTICE =
  "Email sharing and claims are unavailable in this wallet."
/** Added while the escrow is still the sender's to recover. */
export const EMAIL_PAYLINK_SENDER_RECOVERY_NOTE =
  "You can cancel or reclaim these funds when this link's refund window allows."

export class EmailPaylinkUnavailableError extends Error {
  constructor() {
    super("Email paylinks are unavailable in this wallet.")
    this.name = "EmailPaylinkUnavailableError"
  }
}

export function emailPaylinkUiEnabled(): boolean {
  return emailPaylinksEnabled
}

/** True for the email flavor while its UI is off. Any other flavor, or none, is allowed. */
export function emailPaylinkActionsBlocked(flavor: string | undefined): boolean {
  return flavor === "email" && !emailPaylinkUiEnabled()
}

/** The flavor a link fragment names, or undefined when it does not decode: the caller's own decode reports that. */
export function fragmentFlavor(fragment: string): "direct" | "email" | undefined {
  try {
    return decodePaylinkInline(fragment).paylinkType === DEFAULT_CONTRACTS.paylinkEmail
      ? "email"
      : "direct"
  } catch {
    return undefined
  }
}

export function fragmentActionsBlocked(fragment: string): boolean {
  return emailPaylinkActionsBlocked(fragmentFlavor(fragment))
}

export function assertEmailPaylinkActionAllowed(flavor: string | undefined): void {
  if (emailPaylinkActionsBlocked(flavor)) throw new EmailPaylinkUnavailableError()
}

export function assertFragmentActionAllowed(fragment: string): void {
  assertEmailPaylinkActionAllowed(fragmentFlavor(fragment))
}

/** The refusal a promise-returning boundary rejects with, or undefined where the fragment may proceed. */
export function fragmentRefusal(fragment: string): EmailPaylinkUnavailableError | undefined {
  return fragmentActionsBlocked(fragment) ? new EmailPaylinkUnavailableError() : undefined
}

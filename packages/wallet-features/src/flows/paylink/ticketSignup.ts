/**
 * A ticket signup's steps outside its screen: the account binding around its passkey's creation,
 * and what a claim's outcome does to the link. The web's signup flow and the app's engine page run
 * them over their own session.
 */
import type { NameClaimResponse } from "@obsidion/core/types"
import {
  beginTicketSignupAccount,
  clearTicketSignup,
  completeTicketSignupAccount,
  loadTicketSignupAccount,
  loadTicketSignupAttempt,
  peekTicketSignup,
  restartTicketSignupAccount,
  saveTicketSignupAccount,
  type TabStash,
  type TicketDevice,
  type TicketSignupAccount,
  type TicketSignupAttempt,
  type TicketSignupCreating,
  WalletError,
} from "@obsidion/front-core/headless"
import type { LinkDeposit } from "../../paylink/linkDeposit"
import { wireTermsFundTicket } from "../../registration/registrationAsk"
import { abandonPendingRegistration } from "../registration/abandonRegistration"
import { linkIdentity } from "./linkIdentity"

/** This link's attempt on the device: a creation in flight, or the account it bound. */
export function ticketSignupAttempt(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  fragment: string,
): TicketSignupAttempt | null {
  return loadTicketSignupAttempt(own, rpId, linkIdentity(fragment))
}

/**
 * The account an earlier try bound this link's signup to: a retry signs in to it instead of
 * creating another passkey. Throws `onboarding.passkeyUnfinished` while a creation is unfinished.
 */
export function boundTicketAccount(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  fragment: string,
): TicketSignupAccount | null {
  return loadTicketSignupAccount(own, rpId, linkIdentity(fragment))
}

/** The binding a claim retry continues, which must name the keys' account. */
export function ticketAccountFor(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  fragment: string,
  address: string,
): TicketSignupAccount {
  const binding = boundTicketAccount(own, rpId, fragment)
  if (!binding || binding.l2Address.toLowerCase() !== address.toLowerCase())
    throw new WalletError("onboarding.signupUnsaved")
  return binding
}

/** Keeps the tag a retry claims on its binding. */
export async function retagTicketAccount(
  own: TicketDevice,
  rpId: string,
  fragment: string,
  binding: TicketSignupAccount,
  tag: string,
): Promise<void> {
  if (binding.tag !== tag)
    await saveTicketSignupAccount(own, rpId, linkIdentity(fragment), { ...binding, tag })
}

/** Clears the attempt a closed prompt left, so another creation can begin. */
export function restartTicketAccount(
  own: TicketDevice,
  rpId: string,
  fragment: string,
  attemptId: string,
): Promise<void> {
  return restartTicketSignupAccount(own, rpId, linkIdentity(fragment), attemptId)
}

/** A ticket signup's passkey creation, saved before its authenticator opens. */
export interface TicketAccountCreation {
  attempt: TicketSignupCreating
  /** Binds the link to the account the creation saved; resolves once the binding is saved. */
  complete(account: TicketSignupAccount): Promise<void>
}

/**
 * Saves a ticket signup's intent before its passkey's authenticator opens. The attempt
 * `restarting` names, which a closed prompt left, is cleared first. `onAttempt` sees each saved
 * change, a cleared attempt as null.
 */
export async function beginTicketAccount(
  own: TicketDevice,
  rpId: string,
  fragment: string,
  tag: string,
  {
    restarting,
    onAttempt,
  }: { restarting?: string; onAttempt?(attempt: TicketSignupAttempt | null): void } = {},
): Promise<TicketAccountCreation> {
  if (restarting) {
    await restartTicketAccount(own, rpId, fragment, restarting)
    onAttempt?.(null)
  }
  const ticketId = linkIdentity(fragment)
  const attempt = await beginTicketSignupAccount(own, rpId, ticketId, tag)
  onAttempt?.(attempt)
  return {
    attempt,
    complete: (account) =>
      completeTicketSignupAccount(own, rpId, ticketId, attempt.attemptId, account),
  }
}

/**
 * What a ticket signup's pending claim does to its link. A link that pays the name's deposit stays
 * for Home's claim, and one that cannot cover it is claimed on Home as any other. Terms no ticket
 * funds abandon the registration (`registration.ticketRefused`), unless tickets paused: the signed
 * price stands, the link is claimed on Home as any other, and this resolves true.
 */
export async function settleTicketClaim(
  session: Parameters<typeof abandonPendingRegistration>[0] & {
    page: { platform: { storage: { tabStash: TabStash } } }
  },
  outcome: {
    claim: Pick<NameClaimResponse, "terms">
    ticketUnavailable?: true
    depositLink?: LinkDeposit
  },
): Promise<boolean> {
  const { tabStash } = session.page.platform.storage
  const ticket = peekTicketSignup(tabStash)
  if (ticket?.paid) {
    if (!outcome.depositLink) clearTicketSignup(tabStash)
    return false
  }
  if (!ticket || wireTermsFundTicket(outcome.claim.terms)) return false
  if (!outcome.ticketUnavailable) {
    await abandonPendingRegistration(session)
    throw new WalletError("registration.ticketRefused")
  }
  clearTicketSignup(tabStash)
  return true
}

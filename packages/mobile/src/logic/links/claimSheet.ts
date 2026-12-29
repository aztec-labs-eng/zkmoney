import type {
  EngineFailure,
  LinkAmount,
  LinkClaim,
  LinkSplit,
} from "@obsidion/mobile-engine/protocol"
import type { LinkSignUpOffer } from "../signUp/signUp.ts"
import { holdsNext, sheetBeat, type EnginePayment, type SheetBeat } from "../payment/payment.ts"
import { signedOutStep, type SignedOutStep } from "./signedOut.ts"

/** What the claim sheet shows of the paylink the page holds. */
export type ClaimStep =
  /** The page looks the link up, or reads its escrow. */
  | { kind: "reading" }
  /** The page can't read the link, or it is an email-locked one, which the wallet no longer claims. */
  | { kind: "refused"; reason: NonNullable<LinkClaim["refused"]> }
  /** Someone claimed it, or its sender cancelled it. */
  | { kind: "taken" }
  /** Its window closed, or it was made before an upgrade. */
  | { kind: "gone"; reason: "expired" | "retired" }
  /** It can be claimed once the chain opens its window, in the block due at `opensAt`. */
  | { kind: "waiting"; opensAt: number }
  /** The page checks when its window opens, and Claim waits for it. */
  | { kind: "checking" }
  /** The reads missed when its window opens, or what it pays a sign-up for: Try again reads it again. */
  | { kind: "unread" }
  /**
   * Claim, to the account signed in. `waitsForLast`: Claim waits for the last payment to land,
   * since the page runs one at a time.
   */
  | { kind: "ready"; waitsForLast: boolean }
  /**
   * The phone remembers an account: Log in as it. `signUp` is the paylink's sign-up, which Create
   * account starts beside it, once the page has read how the link pays for the @tag.
   */
  | { kind: "logIn"; signUp?: LinkSignUpStep }
  | Exclude<SignedOutStep, { kind: "logIn" }>
  /** No account on the phone: Create account, and Log in with any passkey under it. */
  | LinkSignUpStep
  /** A sign-up from this paylink was interrupted: Log in with its passkey goes on with it. */
  | { kind: "resume"; credentialId: string }
  | { kind: "claiming"; beat: SheetBeat }
  /**
   * The account's own claim of a link that paid for its sign-up runs, as the web's Home makes it.
   * No payment of the sheet's carries it, so Wallet shows none.
   */
  | { kind: "autoClaiming" }
  /**
   * The account's own claim landed. `received` is what the account got, and `registering` the @tag
   * the claim paid for, while the network sweeps the registration's deposit.
   */
  | { kind: "claimed"; received?: LinkAmount; registering?: string }
  /** The claim failed, and the money stayed in the link. */
  | { kind: "failed"; failure: EngineFailure }

/**
 * Create account from the paylink. `offer` is how the link pays for the @tag: its golden ticket,
 * which pays for any free tag, or the drawn tag's own price, with `split` once priced. With `none`
 * the account is the app's own sign-up, and the link is claimed to it after. `why` is why no ticket
 * applies, for a development build's debug line.
 */
export interface LinkSignUpStep {
  kind: "signUp"
  offer: LinkSignUpOffer
  split?: LinkSplit
  /** The split for a @tag the person picks, where the link pays a chosen name's price. */
  chosenSplit?: LinkSplit
  why?: string
}

export interface ClaimContext {
  /** The account's payment: the claim's beat while it runs. */
  payment: EnginePayment | undefined
  /** The phone remembers an account, which Log in opens. */
  remembered: boolean
  /** The passkey that last logged in to that account, by its id. */
  rememberedKey?: string
  /** The sheet asked the page for a claim, and the page has not replied. */
  asking: boolean
  /** The reply to the sheet's last Claim, when the page refused it before it ran. */
  refusal?: EngineFailure
}

/** A closed passkey sheet claims nothing, and is no failure. */
const failed = (failure: EngineFailure | undefined) =>
  failure && failure.code !== "aborted" ? failure : undefined

/**
 * A claim the node may hold. The payment notice carries it from the passkey's answer on, so the
 * sheet shows it only on its way there, or failed, after Try again.
 */
const sentClaim = (payment: EnginePayment | undefined): ClaimStep =>
  payment?.kind === "claimPaylink" && payment.step === "failed"
    ? { kind: "failed", failure: payment.failure }
    : { kind: "claiming", beat: "sending" }

/** A phone with no account signs up from the link, as the web's visitor page offers it. */
function signUpStep(signUp: LinkClaim["signUp"]): ClaimStep {
  if (!signUp) return { kind: "reading" }
  if (signUp.offer === "unread") return { kind: "unread" }
  if (signUp.offer === "resume") return { kind: "resume", credentialId: signUp.credentialId }
  if (signUp.offer === "none") return { kind: "signUp", offer: "none", why: signUp.why }
  if (signUp.offer === "paid")
    return {
      kind: "signUp",
      offer: "paid",
      split: signUp.split,
      ...(signUp.chosenSplit && { chosenSplit: signUp.chosenSplit }),
      why: signUp.why,
    }
  return { kind: "signUp", offer: "ticket", ...(signUp.split && { split: signUp.split }) }
}

/** The sheet's step for `view`, the `linkClaim` Store's value. */
export function claimStep(view: LinkClaim | undefined, context: ClaimContext): ClaimStep {
  if (!view) return { kind: "reading" }
  const { claim, registering } = view
  if (claim?.auto && claim.state === "claimed")
    return {
      kind: "claimed",
      ...(claim.received && { received: claim.received }),
      ...(registering && { registering }),
    }
  if (claim?.auto && claim.state !== "failed") return { kind: "autoClaiming" }
  if (claim?.state === "claimed" || claim?.state === "sent") return sentClaim(context.payment)
  if (claim?.state === "running" || context.asking) {
    const { payment } = context
    return {
      kind: "claiming",
      beat: payment?.kind === "claimPaylink" ? sheetBeat(payment) : "preparing",
    }
  }
  const failure = failed(claim?.state === "failed" ? claim.failure : context.refusal)
  if (failure) return { kind: "failed", failure }
  if (view.refused) return { kind: "refused", reason: view.refused }
  if (view.reading) return { kind: "reading" }
  // This account's claim paid for its @tag, and the tag registers.
  if (registering) return { kind: "claimed", registering }
  if (view.status === "claimed") return { kind: "taken" }
  if (view.status !== "unclaimed") return { kind: "gone", reason: view.status }
  const signedOut = signedOutStep(view, context.remembered)
  if (signedOut?.kind === "noAccount") return signUpStep(view.signUp)
  if (signedOut) {
    const signUp = signUpStep(view.signUp)
    // The phone remembers an account once its sign-up finished, so its log-in is the usual one.
    if (signUp.kind === "resume" && signUp.credentialId !== context.rememberedKey) return signUp
    return { kind: "logIn", ...(signUp.kind === "signUp" && { signUp }) }
  }
  if (view.noteMissed) return { kind: "unread" }
  if (view.open) return { kind: "ready", waitsForLast: holdsNext(context.payment) }
  if (view.opensAt !== undefined) return { kind: "waiting", opensAt: view.opensAt }
  return { kind: "checking" }
}

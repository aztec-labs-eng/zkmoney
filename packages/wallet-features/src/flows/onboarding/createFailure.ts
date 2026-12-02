import { WalletError, isPasskeyRefusal } from "@obsidion/core/errors"
import type { PasskeyTypes, SignInRoute } from "@obsidion/core/types"
import type { ExtensionAdvice, RouteRefusal, WalletPlatform } from "@obsidion/front-core/headless"
import { phoneInReach } from "../identity/ceremonyGate"
import { onboardingErrors } from "./onboardingErrorCopy"

/**
 * The gate's terms a creation's refusal reads: the creation the sheet offered, by whether it ran on
 * this computer, its OS, the managers it admitted, and the Chrome tip it showed.
 */
export type CreateTypes = PasskeyTypes & {
  creation: {
    local: boolean
    os?: string
    managers?: readonly string[]
    chromeTip?: string | false
  }
}

/** A creation as the gate opened it, and the ticket attempt it began. */
export type CreateAttempt<P extends CreateTypes = CreateTypes> = {
  choice?: P["choice"]
  /** The route the gate derived from `choice`. */
  route?: SignInRoute
  reach: P["reach"]
  /** The gate's decision for this laptop, so a refusal's advice follows what the sheet offered. */
  creation?: P["creation"]
  ticketAttemptId?: string
}

/** A creation's refusal, with what it attempted so the card's actions can go back to the sheet. */
export type CreateRefusal<P extends CreateTypes = CreateTypes> = RouteRefusal & {
  choice?: P["choice"]
  ticketAttemptId?: string
}

/** What a creation's failure reads of the front: its passkey policy and its words for an error. */
type CreatePlatform = Pick<WalletPlatform, "passkey" | "errors" | "now">

/** A sign-up saved on this computer, in a browser whose sheet said Chrome could keep it here. */
const chromeAdviceFor = (err: WalletError, attempted: CreateAttempt | undefined): boolean =>
  err.code === "passkey.phoneRequired" && attempted?.creation?.chromeTip === "gpm"

/**
 * A Windows sign-up on this computer that 1Password answered without key material gets the
 * 1Password advice: its Windows app returns none, its browser extension does. The wording follows
 * whether the script answering the page's creation is 1Password's.
 */
function extensionAdviceFor(
  platform: CreatePlatform,
  err: WalletError,
  attempted: CreateAttempt | undefined,
): ExtensionAdvice | undefined {
  if (attempted?.route !== "this-device" || !attempted.creation?.local) return undefined
  const { os, managers } = attempted.creation
  if (os !== "windows" || !managers?.includes("1password")) return undefined
  if (err.code !== "passkey.noPrf" || err.data?.manager !== "1password") return undefined
  return platform.passkey.extension() === "1password" ? "use" : "install"
}

/** The pop-up a refusal points at answers only the 1Password option, so its retry opens there. */
export const retryChoiceFor = <P extends CreateTypes>(
  refusal: CreateRefusal<P>,
): P["choice"] | "1password" | undefined =>
  refusal.extensionAdvice === "use" && refusal.choice === "computer" ? "1password" : refusal.choice

/**
 * Where the picker opens again after a refusal: 1Password where its extension can answer, else the
 * phone where one can take over from this computer, which stays a pick away.
 */
export const reopenChoiceFor = <P extends CreateTypes>(refusal: CreateRefusal<P>) =>
  refusal.extensionAdvice === "use"
    ? retryChoiceFor(refusal)
    : phoneInReach(refusal)
    ? ("phone" as const)
    : undefined

/** How a failed passkey step ends: its card, the sheet again, an error line, or nothing at all. */
export type CreateFailure<P extends CreateTypes = CreateTypes> =
  | { kind: "refusal"; refusal: CreateRefusal<P>; toCreate: boolean }
  | {
      kind: "reopen"
      openOn: P["choice"]
      /** Why the sheet opens again: nothing finished, or the browser blocked its prompt once or again. */
      reopened: "unfinished" | "blocked" | "blocked-again"
      restart?: string
    }
  | { kind: "error"; error: unknown }
  | { kind: "silent" }

/**
 * Classifies the passkey step's failure. `attempted` is the creation's, if this was one; `portable`
 * says it could start again in another browser. `fastRefusals` counts the refusals in a row before
 * any prompt opened: the second says to try another browser.
 */
export function classifyCreateFailure<P extends CreateTypes>(
  platform: CreatePlatform,
  err: unknown,
  {
    attempted,
    portable,
    fastRefusals,
  }: {
    attempted?: CreateAttempt<P>
    portable: boolean
    fastRefusals: number
  },
): { failure: CreateFailure<P>; fastRefusals: number } {
  const { passkey } = platform
  const unusable = portable ? passkey.inAppRefusal(err) : undefined
  const leftover = passkey.written(err)
  const cancelled = !unusable && passkey.isCancelled(err) && !leftover
  const blocked = cancelled && passkey.blockedPrompt(err)
  const refusals = blocked ? fastRefusals + 1 : 0
  const ended = (failure: CreateFailure<P>) => ({ failure, fastRefusals: refusals })
  if (unusable)
    return ended({
      kind: "refusal",
      refusal: { ...unusable, cause: err, leftover },
      toCreate: true,
    })
  if (cancelled) {
    // Nothing was made: no error, just back to where it opened. A laptop's sheet re-opens on the
    // option it ran, saying why; a phone is left on its button. A ticket attempt begun for the
    // prompt is restarted by the next pick, before its replacement begins.
    if (!attempted?.choice) return ended({ kind: "silent" })
    return ended({
      kind: "reopen",
      openOn: attempted.choice,
      reopened: blocked ? (refusals > 1 ? "blocked-again" : "blocked") : "unfinished",
      restart: attempted.ticketAttemptId,
    })
  }
  if (err instanceof WalletError && isPasskeyRefusal(err.code)) {
    const appleRefusedHere = err.code === "passkey.laptopRefused" && err.data?.kind === "apple"
    const refusal: CreateRefusal<P> = {
      name: err.code,
      message: platform.errors.message(err),
      leftover,
      ...(appleRefusedHere ? { appleRefusedHere } : {}),
      ...(chromeAdviceFor(err, attempted) ? { chromeAdvice: true } : {}),
      extensionAdvice: extensionAdviceFor(platform, err, attempted),
      ...attempted,
    }
    return ended({ kind: "refusal", refusal, toCreate: false })
  }
  if (leftover) {
    // A passkey was saved before this failed, so the card that links the cleanup shows it.
    const { name } = err as { name?: unknown }
    const refusal: CreateRefusal<P> = {
      name: typeof name === "string" ? name : "Error",
      message: onboardingErrors(platform).passkeyErrorMessage(err),
      cause: err,
      leftover,
      ...attempted,
    }
    return ended({ kind: "refusal", refusal, toCreate: false })
  }
  return ended({ kind: "error", error: err })
}

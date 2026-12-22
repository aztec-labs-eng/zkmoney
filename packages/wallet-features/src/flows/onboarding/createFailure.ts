import { WalletError, isPasskeyRefusal } from "@obsidion/core/errors"
import type { PasskeyTypes, SignInRoute } from "@obsidion/core/types"
import type { ExtensionAdvice, RouteRefusal, WalletPlatform } from "@obsidion/front-core/headless"
import { phoneInReach } from "../identity/ceremonyGate"
import { onboardingErrors } from "./onboardingErrorCopy"

export type CreateTypes = PasskeyTypes & {
  creation: {
    local: boolean
    os?: string
    managers?: readonly string[]
    chromeTip?: string | false
  }
}

export type CreateAttempt<P extends CreateTypes = CreateTypes> = {
  choice?: P["choice"]
  route?: SignInRoute
  reach: P["reach"]
  creation?: P["creation"]
  ticketAttemptId?: string
}

export type CreateRefusal<P extends CreateTypes = CreateTypes> = RouteRefusal & {
  choice?: P["choice"]
  ticketAttemptId?: string
}

type CreatePlatform = Pick<WalletPlatform, "passkey" | "errors" | "now">

const chromeAdviceFor = (err: WalletError, attempted: CreateAttempt | undefined): boolean =>
  err.code === "passkey.phoneRequired" && attempted?.creation?.chromeTip === "gpm"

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

export const retryChoiceFor = <P extends CreateTypes>(
  refusal: CreateRefusal<P>,
): P["choice"] | "1password" | undefined =>
  refusal.extensionAdvice === "use" && refusal.choice === "computer" ? "1password" : refusal.choice

export const reopenChoiceFor = <P extends CreateTypes>(refusal: CreateRefusal<P>) =>
  refusal.extensionAdvice === "use"
    ? retryChoiceFor(refusal)
    : phoneInReach(refusal)
    ? ("phone" as const)
    : undefined

export type CreateFailure<P extends CreateTypes = CreateTypes> =
  | { kind: "refusal"; refusal: CreateRefusal<P>; toCreate: boolean }
  | {
      kind: "reopen"
      openOn: P["choice"]
      reopened: "unfinished" | "blocked" | "blocked-again"
      restart?: string
    }
  | { kind: "error"; error: unknown }
  | { kind: "silent" }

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
    if (!attempted?.choice) return ended({ kind: "silent" })
    return ended({
      kind: "reopen",
      openOn: attempted.choice,
      reopened: blocked ? (refusals > 1 ? "blocked-again" : "blocked") : "unfinished",
      restart: attempted.ticketAttemptId,
    })
  }
  if (err instanceof WalletError && isPasskeyRefusal(err.code)) {
    const refusal: CreateRefusal<P> = {
      code: err.code,
      data: err.data,
      cause: err,
      leftover,
      ...(chromeAdviceFor(err, attempted) ? { chromeAdvice: true } : {}),
      extensionAdvice: extensionAdviceFor(platform, err, attempted),
      ...attempted,
    }
    return ended({ kind: "refusal", refusal, toCreate: false })
  }
  if (leftover) {
    const { name } = err as { name?: unknown }
    const refusal: CreateRefusal<P> = {
      name: typeof name === "string" ? name : "Error",
      words: onboardingErrors(platform).passkeyErrorMessage(err),
      cause: err,
      leftover,
      ...attempted,
    }
    return ended({ kind: "refusal", refusal, toCreate: false })
  }
  return ended({ kind: "error", error: err })
}

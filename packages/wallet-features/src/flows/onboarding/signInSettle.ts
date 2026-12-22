import { WalletError, isPasskeyRefusal } from "@obsidion/core/errors"
import {
  type ExtensionAdvice,
  type MismatchVerdict,
  type Observation,
  type PasskeyAttemptReading,
  type RefusalExtras,
  type RouteRefusal,
  type WalletPlatform,
  DIFFERENT_PASSKEY,
  INCONCLUSIVE,
  NO_PASSKEY_RECORDED,
  NOT_REPRODUCED_HERE,
  PASSKEY_KEY_MISMATCH,
  PASSKEY_NOT_OFFERED,
  PASSKEY_NOT_ON_DEVICE,
  REGISTRY_UNANCHORED,
  RESERVED_REGISTRATION,
} from "@obsidion/front-core/headless"
import { failureCode, type FailureCode } from "../../failureCode"
import { fmt } from "../../fmt"
import copy from "../../onboarding/EnterAppScreen/EnterAppScreen.copy"
import { isCommittedFailure } from "../identity/passkeyAccount"
import {
  BY_TAG_FAILURE_CODES,
  diagnoseUnknown,
  type MissDiagnosis,
  type UnknownDiagnosis,
} from "./findPasskeyByTag"
import type { EnterResult } from "./oxideOnboarding"

export type SettlePlatform = Pick<WalletPlatform, "passkey" | "errors" | "telemetry" | "authErrors">

export type Refusal = RouteRefusal & SignInExtras

type SignInExtras = RefusalExtras & {
  committed?: boolean
  probeCommitted?: boolean
  resumeTag?: string
}

export type SignInKind = "probe" | "enter" | "pinned"

type Unknown = Extract<EnterResult, { reason: "unknown" }>

export const NO_RETRY: ReadonlySet<string> = new Set([
  "passkey.noWallet",
  PASSKEY_NOT_OFFERED,
  PASSKEY_NOT_ON_DEVICE,
  "passkey.claimMismatch",
  PASSKEY_KEY_MISMATCH,
  DIFFERENT_PASSKEY,
  NOT_REPRODUCED_HERE,
  INCONCLUSIVE,
  NO_PASSKEY_RECORDED,
  "passkey.setUnread",
])

function extensionAdviceFor(platform: SettlePlatform, e: WalletError): ExtensionAdvice | undefined {
  if (e.code !== "passkey.noPrf") return undefined
  if (e.data?.attachment !== "platform") return undefined
  if (!platform.passkey.onWindows()) return undefined
  return platform.passkey.extension() === "1password" ? "use" : "install"
}

export const refusalOf = (
  platform: SettlePlatform,
  e: WalletError,
  extra?: SignInExtras,
): Refusal => ({
  code: e.code,
  data: e.data,
  extensionAdvice: extensionAdviceFor(platform, e),
  cause: e,
  ...extra,
})

export const macHelpFor = (
  platform: SettlePlatform,
  observed: Pick<Observation, "attachment" | "recordAaguid"> | undefined,
  lead = false,
): RefusalExtras =>
  platform.passkey.macCopyMayBeWrong(observed)
    ? { macUpdate: true, ...(lead ? { macPhone: true } : {}) }
    : {}

const mismatchCard = (
  platform: SettlePlatform,
  verdict: MismatchVerdict | undefined,
  observed?: Pick<Observation, "attachment" | "recordAaguid">,
): Refusal => ({
  code: "passkey.storedAddressMismatch",
  ...(verdict && { data: { verdict } }),
  ...macHelpFor(platform, observed, verdict === "wrong-key"),
})

export function missDiagnosisCard(diagnosis: MissDiagnosis, tag: string): Refusal | undefined {
  switch (diagnosis) {
    case "REGISTRY_UNANCHORED":
      return { name: REGISTRY_UNANCHORED, words: fmt(copy.diagnosis.unanchored, { tag }) }
    case "NOT_REPRODUCED_HERE":
      return { name: NOT_REPRODUCED_HERE, words: fmt(copy.diagnosis.notReproducedHere, { tag }) }
    case "DIFFERENT_PASSKEY":
      return { name: DIFFERENT_PASSKEY, words: fmt(copy.diagnosis.differentPasskey, { tag }) }
    case "INCONCLUSIVE":
      return { name: INCONCLUSIVE, words: fmt(copy.diagnosis.inconclusive, { tag }) }
    default:
      return undefined
  }
}

const DIAGNOSIS_ROWS: Record<Exclude<UnknownDiagnosis, "LOCAL_COPY_WRONG_KEY">, string> = {
  REGISTRY_UNANCHORED,
  PASSKEY_KEY_MISMATCH,
}

export const reservedCard = (tag: string): Refusal => ({
  name: RESERVED_REGISTRATION,
  words: fmt(copy.reserved, { tag }),
  resumeTag: tag,
})

export const enterOutcome =
  (pinnedTo?: string) =>
  (result: EnterResult): PasskeyAttemptReading | undefined => {
    if (result.entered || result.reason !== "unknown") return undefined
    if (pinnedTo === undefined) return { outcome: "refused", reason: "no_wallet_for_passkey" }
    return diagnoseUnknown(result, pinnedTo) === "REGISTRY_UNANCHORED"
      ? { outcome: "failed", reason: "registry_unconfirmed" }
      : { outcome: "refused", reason: "passkey_mismatch" }
  }

export function walletPath(raw: string | undefined, origin: string): string | undefined {
  if (!raw?.startsWith("/")) return undefined
  try {
    const url = new URL(raw, origin)
    if (url.origin !== origin || url.pathname.startsWith("//")) return undefined
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return undefined
  }
}

export function pinnedMiss(
  platform: SettlePlatform,
  result: Unknown,
  { tag, l2Address, moreKeys }: { tag: string; l2Address: string; moreKeys?: boolean },
): { code: FailureCode; refusal: Refusal } {
  if (result.storedAddressMismatch && result.verdict)
    return {
      code: BY_TAG_FAILURE_CODES.PASSKEY_KEY_MISMATCH,
      refusal: mismatchCard(platform, result.verdict, result.observed),
    }
  const diagnosis = diagnoseUnknown(result, l2Address, {
    laptop: platform.passkey.onLaptop(),
    moreKeys: moreKeys !== false,
  })
  const code = BY_TAG_FAILURE_CODES[diagnosis]
  if (diagnosis === "LOCAL_COPY_WRONG_KEY")
    return { code, refusal: mismatchCard(platform, "wrong-key", result.observed) }
  const unanchored = diagnosis === "REGISTRY_UNANCHORED"
  return {
    code,
    refusal: {
      name: DIAGNOSIS_ROWS[diagnosis],
      words: fmt(unanchored ? copy.unanchored : copy.keyMismatch, { tag }),
      ...(unanchored ? {} : macHelpFor(platform, result.observed)),
    },
  }
}

export function classifyEntryFailure(
  platform: SettlePlatform,
  e: unknown,
  kind: SignInKind,
  tag: string,
): { refusal?: Refusal; code?: FailureCode | null; reported?: boolean } {
  const { passkey, authErrors } = platform
  const pinned = kind === "pinned"
  const unusable = kind === "probe" ? undefined : passkey.inAppRefusal(e)
  if (passkey.isCancelled(e) || passkey.noCredential(e))
    return {
      code: pinned ? BY_TAG_FAILURE_CODES.promptClosed : "passkey_prompt_closed",
      refusal: unusable
        ? { ...unusable, cause: e }
        : pinned
        ? { name: PASSKEY_NOT_ON_DEVICE, words: fmt(copy.notOnDevice, { tag }), cause: e }
        : { name: PASSKEY_NOT_OFFERED, words: copy.notOffered, cause: e },
    }
  if (e instanceof WalletError && e.code === "passkey.storedAddressMismatch")
    return {
      code: failureCode(e),
      refusal: {
        ...mismatchCard(platform, authErrors.mismatchVerdict(e), authErrors.observed(e)),
        cause: e,
      },
    }
  if (e instanceof WalletError && e.code === "passkey.claimMismatch")
    return {
      code: BY_TAG_FAILURE_CODES.wrongCredential,
      refusal: { code: e.code, cause: e },
    }
  if (
    e instanceof WalletError &&
    (isPasskeyRefusal(e.code) ||
      (kind !== "probe" &&
        (e.code === "passkey.envelopeUnopened" || e.code === "passkey.setUnread")))
  )
    return { code: failureCode(e), refusal: refusalOf(platform, e) }
  if (isCommittedFailure(e))
    return {
      reported: true,
      refusal: { name: "error", words: copy.network, probeCommitted: true, cause: e },
    }
  if (kind === "probe") return { code: failureCode(e) }
  if (unusable) return { code: failureCode(e), refusal: { ...unusable, cause: e } }
  return { reported: true, refusal: { name: "error", words: copy.network, cause: e } }
}

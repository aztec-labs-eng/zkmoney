import { WalletError, bestEffort } from "@obsidion/core/errors"
import type { BackupKeyCreation, PrfSlot } from "@obsidion/core/types"
import {
  type PasskeyAssertResult,
  type PasskeyAttachment,
  type PasskeyCeremony,
  type PasskeyCreateResult,
  type PasskeyHint,
  extensionAnswersPasskeys,
} from "./ceremony/passkeyCeremony.js"
import { bytesToBase64Url } from "./ceremony/bytes.js"
import { decodeUserHandle } from "./ceremony/userHandle.js"
import type { BackupAddChoice } from "./options/backupAddOptions.js"
import {
  BACKUP_CANDIDATES,
  BACKUP_CREATION_HINTS,
  type BackupCandidates,
  type BackupPasskeyFacts,
  backupCreationFacts,
  backupPrfFrom,
  backupProviderAllowed,
  backupSignInFacts,
  sameBackupManager,
} from "./rules/backupAdmission.js"
import { recoverPubkeyFromAssertions } from "./ceremony/pubkeyRecovery.js"
import { prfSalts } from "./derivation.js"
import type { DevicePosture } from "./browser/devicePosture.js"
import type { UserAgentInfo } from "./browser/userAgentInfo.js"
import { type Evidence, evidenceOf, isComplete, prfOutputFor } from "./rules/evidence.js"
import type { LocalManager } from "./rules/laptopCreation.js"
import { mislabelledAssertion, mislabelledCreation } from "./browser/passkeyCapabilities.js"
import {
  type Advice,
  backupRefused,
  creationIncomplete,
  existingBackupRefused,
  laptopRefused,
  markPasskeyWritten,
  noPrf,
  providerUnsupported,
  relatedOrigin,
} from "./refusals/passkeyErrors.js"
import {
  type CreationRoute,
  localManagerFor,
  localProviderVerdict,
  protonPassAdmitted,
  providerAllowed,
  providerNameFor,
  providerSlugFor,
  isNonDiscoverable,
  refusalKindFor,
} from "./rules/passkeyProviders.js"
import { creationProvenanceFor } from "./rules/provenance.js"
import {
  LAPTOP_CREATION_HINTS,
  LAPTOP_LOCAL_HINTS,
  checkAssertionRoute,
  checkCreationRoute,
  creationHintsFor,
  creationTimeoutMs,
  impliedKeyTransports,
  isSecurityKey,
  offerableTransports,
  requestedAttachment,
  residentKeyFor,
  signInHintsFor,
  slotForAttachment,
} from "./rules/slotRule.js"

export type ObservedCeremony =
  | { phase: "created"; result: PasskeyCreateResult }
  | { phase: "chained" | "asserted"; result: PasskeyAssertResult }

export type CeremonyObserver = (event: ObservedCeremony) => void | Promise<void>

export type PasskeyCreationOptions = {
  posture: DevicePosture
  rpId: string
  rpName: string
  userName: string
  laptopHints?: readonly PasskeyHint[] | null
  userAgent?: UserAgentInfo
  localCreation?: {
    managers: readonly LocalManager[]
    appleWithdrawn?: boolean
    appleKeyAtCreation?: boolean
  }
  extensionAllowed?: true
  extraProviders?: readonly string[]
  challengeForChained: () => Promise<Uint8Array> | Uint8Array
  misreportsCrossDevice?: boolean
  attachmentLabelTrusted?: boolean
  observe?: CeremonyObserver
  signal?: AbortSignal
}

export type PasskeyCreation = {
  created: PasskeyCreateResult
  chained?: PasskeyAssertResult
  slot: PrfSlot
  prfOutput: Uint8Array
  securityKey: boolean
  backupEligible: boolean
  nonDiscoverable?: true
}

function answeringProvider(
  created: PasskeyCreateResult,
  securityKey: boolean,
  options: PasskeyCreationOptions,
): string | undefined {
  if (!options.attachmentLabelTrusted || options.misreportsCrossDevice) return undefined
  if (refusalKindFor(created.aaguid, securityKey) !== "manager") return undefined
  return providerNameFor(created.aaguid)
}

function bitwardenAdvice(posture: DevicePosture, bitwarden: boolean): Advice | undefined {
  if (posture !== "laptop" || !bitwarden || !extensionAnswersPasskeys("create")) return undefined
  const host = globalThis.location?.hostname
  return host ? { advice: "bitwarden", host } : undefined
}

function samsungPassAdvice(route: CreationRoute, aaguid: string | undefined): Advice | undefined {
  if (providerSlugFor(aaguid) !== "samsung_pass") return undefined
  return route.posture === "laptop" && route.attachment === "cross-platform"
    ? { advice: "samsungPass" }
    : undefined
}

function microsoftPasswordManagerAdvice(
  aaguid: string | undefined,
  localManagers: readonly LocalManager[] | undefined,
  userAgent: UserAgentInfo | undefined,
): Advice | undefined {
  if (providerSlugFor(aaguid) !== "microsoft_password_manager") return undefined
  return localManagers?.includes("windows_hello") && userAgent?.browserFamily === "edge"
    ? { advice: "microsoftPasswordManager" }
    : undefined
}

function withBitwardenAdvice(error: unknown, posture: DevicePosture): unknown {
  if (
    !(error instanceof WalletError) ||
    error.code !== "passkey.relatedOrigin" ||
    error.data?.bitwarden !== "true"
  )
    return error
  const advice = bitwardenAdvice(posture, true)
  return advice ? relatedOrigin(error.cause, { bitwarden: true, advice }) : error
}

const asCrossDevice = <T extends { authenticatorAttachment?: PasskeyAttachment }>(
  result: T,
): T => ({
  ...result,
  authenticatorAttachment: "cross-platform",
})

export async function runPasskeyCreation(
  ceremony: PasskeyCeremony,
  options: PasskeyCreationOptions,
): Promise<PasskeyCreation> {
  const { posture, rpId } = options
  const localManagers = options.localCreation?.managers
  const local = localManagers !== undefined
  const hints = creationHintsFor(posture, options.laptopHints, local)
  const requested = requestedAttachment(posture, local)
  const timeoutMs = creationTimeoutMs(posture, local)
  const ending = options.signal ? { signal: options.signal } : {}
  const salts = await prfSalts()
  const reported = await ceremony
    .create({
      rpId,
      rpName: options.rpName,
      userName: options.userName,
      authenticatorAttachment: requested,
      hints,
      residentKey: residentKeyFor(posture, hints),
      provenance: creationProvenanceFor({
        posture,
        userAgent: options.userAgent,
        requested,
        laptopHints: options.laptopHints,
      }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(options.extensionAllowed ? { extensionAllowed: true } : {}),
      ...ending,
      ...salts,
    })
    .catch((error: unknown) => {
      throw withBitwardenAdvice(error, posture)
    })
  try {
    await options.observe?.({ phase: "created", result: reported })
    const securityKey = isSecurityKey(reported)
    const corrected = mislabelledCreation({
      reported,
      requested,
      misreportsCrossDevice: options.misreportsCrossDevice,
    })
    const created = corrected ? asCrossDevice(reported) : reported
    const advice = bitwardenAdvice(posture, providerSlugFor(created.aaguid) === "bitwarden")
    checkCreationRoute(
      posture,
      created.authenticatorAttachment,
      securityKey,
      answeringProvider(created, securityKey, options),
      localManagers,
      advice,
    )
    const manager = localManagerFor(created.aaguid)
    const windowsHello =
      !securityKey &&
      localManagers?.includes("windows_hello") === true &&
      manager === "windows_hello"
    const proton =
      !securityKey &&
      manager === "proton" &&
      protonPassAdmitted({
        posture,
        osFamily: options.userAgent?.osFamily,
        localManagers,
        extensionAllowed: options.extensionAllowed,
      })
    const route = {
      posture,
      attachment: created.authenticatorAttachment,
      userAgent: options.userAgent,
    }
    if (
      !windowsHello &&
      !proton &&
      !providerAllowed(created.aaguid, securityKey, options.extraProviders, route)
    ) {
      throw providerUnsupported(refusalKindFor(created.aaguid, securityKey), {
        providerName: providerNameFor(created.aaguid),
        localManagers,
        advice:
          advice ??
          samsungPassAdvice(route, created.aaguid) ??
          microsoftPasswordManagerAdvice(created.aaguid, localManagers, options.userAgent),
        userAgent: options.userAgent,
      })
    }
    if (localManagers && !securityKey) {
      const verdict = localProviderVerdict(created.aaguid, localManagers, options.extraProviders)
      if (verdict === "apple") {
        throw laptopRefused(
          options.localCreation?.appleWithdrawn ? "apple-withdrawn" : "apple",
          localManagers,
        )
      }
      if (verdict === "unnamed") {
        throw localManagers.includes("windows_hello")
          ? laptopRefused(
              "windows-hello",
              localManagers.filter((m) => m !== "windows_hello"),
            )
          : laptopRefused("unnamed", localManagers)
      }
      if (verdict === "unsupported") {
        throw providerUnsupported("manager", {
          providerName: providerNameFor(created.aaguid),
          localManagers,
          advice,
        })
      }
    }
    const slot = slotForAttachment(created.authenticatorAttachment!)

    let evidence = evidenceOf(created)
    let chained: PasskeyAssertResult | undefined
    if (!isComplete(evidence, slot)) {
      if (corrected) throw creationIncomplete("mislabelled")
      const labelUntrusted = !options.attachmentLabelTrusted || options.misreportsCrossDevice
      const apple = manager === "apple"
      const appleNeedsKey = apple && options.localCreation?.appleKeyAtCreation === true
      if (localManagers && !securityKey && (labelUntrusted || appleNeedsKey)) {
        if (!apple) throw creationIncomplete("unverified")
        throw laptopRefused(
          "apple",
          localManagers.filter((m) => m !== "apple"),
        )
      }
      const challenge = await options.challengeForChained()
      const again = securityKey
        ? {
            hints: ["security-key"] as const,
            ...(created.transports?.length ? { transports: created.transports } : {}),
          }
        : { hints: posture === "laptop" ? hints : undefined }
      chained = await ceremony.assert({
        rpId,
        challenge,
        credentialIds: [created.credentialId],
        ...again,
        ...ending,
        ...salts,
      })
      await options.observe?.({ phase: "chained", result: chained })
      if (chained.credentialId !== created.credentialId) {
        throw creationIncomplete("other-credential")
      }
      checkCreationRoute(
        posture,
        chained.authenticatorAttachment,
        securityKey,
        undefined,
        localManagers,
      )
      evidence = evidenceOf(chained)
    }

    options.signal?.throwIfAborted()
    return {
      created,
      chained,
      slot,
      securityKey,
      prfOutput: readPrfOrRefuseKey(evidence, slot, {
        securityKey,
        windowsHello,
        localManagers,
        createdAaguid: created.aaguid,
      }),
      backupEligible: evidence.backupEligible === true,
      ...(isNonDiscoverable({ ...created, osFamily: options.userAgent?.osFamily }) && {
        nonDiscoverable: true as const,
      }),
    }
  } catch (err) {
    forgetCredential(rpId, reported.credentialId)
    throw markPasskeyWritten(err)
  }
}

function readPrfOrRefuseKey(
  evidence: Evidence,
  slot: PrfSlot,
  answer: {
    securityKey: boolean
    windowsHello: boolean
    localManagers: readonly LocalManager[] | undefined
    createdAaguid: string | undefined
  },
): Uint8Array {
  const { securityKey, windowsHello, localManagers } = answer
  try {
    return prfOutputFor(evidence, slot, securityKey || windowsHello, localManagers)
  } catch (err) {
    if (!(err instanceof WalletError) || err.code !== "passkey.noPrf") throw err
    if (securityKey) throw new WalletError("passkey.securityKeyNoPrf")
    const manager = localManagerFor(answer.createdAaguid)
    if (localManagers && manager === "apple") {
      throw laptopRefused(
        "apple",
        localManagers.filter((m) => m !== "apple"),
      )
    }
    const others =
      windowsHello || manager === "proton"
        ? localManagers?.filter((m) => m !== manager)
        : localManagers
    throw noPrf({ localManagers: others, manager })
  }
}

export type BackupPasskeyCreationOptions = {
  posture: DevicePosture
  rpId: string
  rpName: string
  userName: string
  userAgent?: UserAgentInfo
  choice?: BackupAddChoice
  signUpAaguid?: string
  extraProviders?: readonly string[]
  candidates?: BackupCandidates
  challengeForChained: () => Promise<Uint8Array> | Uint8Array
  observe?: CeremonyObserver
  signal?: AbortSignal
}

export type BackupPasskeyCreation = BackupKeyCreation & {
  created: PasskeyCreateResult
  chained?: PasskeyAssertResult
  facts: BackupPasskeyFacts
}

type BackupRequest = {
  hints: readonly PasskeyHint[]
  extensionAllowed?: true
  local: boolean
}

function backupRequestFor(choice: BackupAddChoice | undefined): BackupRequest {
  switch (choice) {
    case "1password":
      return { hints: LAPTOP_LOCAL_HINTS, local: true }
    case "proton":
      return { hints: LAPTOP_LOCAL_HINTS, extensionAllowed: true, local: true }
    case "phone":
    case "phone-or-key":
      return { hints: LAPTOP_CREATION_HINTS, local: false }
    case "key":
      return { hints: ["security-key"], local: false }
    default:
      return { hints: BACKUP_CREATION_HINTS, local: true }
  }
}

export async function runBackupPasskeyCreation(
  ceremony: PasskeyCeremony,
  options: BackupPasskeyCreationOptions,
): Promise<BackupPasskeyCreation> {
  const { posture, rpId } = options
  const ending = options.signal ? { signal: options.signal } : {}
  const salts = await prfSalts()
  const request = backupRequestFor(options.choice)
  const timeoutMs = creationTimeoutMs(posture, request.local)
  let written: string | undefined
  const created = await ceremony
    .create({
      rpId,
      rpName: options.rpName,
      userName: options.userName,
      hints: request.hints,
      residentKey: residentKeyFor(posture, request.hints),
      ...(request.extensionAllowed ? { extensionAllowed: true } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      provenance: creationProvenanceFor({
        posture,
        userAgent: options.userAgent,
        requested: requestedAttachment(posture, request.local),
        laptopHints: request.hints,
      }),
      onWritten: (id) => {
        written = id
      },
      ...ending,
      ...salts,
    })
    .catch((error: unknown) => {
      if (written) forgetCredential(rpId, written)
      throw error
    })
  try {
    await options.observe?.({ phase: "created", result: created })
    const securityKey = isSecurityKey(created)
    const admitted = backupProviderAllowed(
      {
        aaguid: created.aaguid,
        securityKey,
        attachment: created.authenticatorAttachment,
        osFamily: options.userAgent?.osFamily ?? "unknown",
      },
      { extraProviders: options.extraProviders, candidates: options.candidates },
    )
    const refusal = { providerName: providerNameFor(created.aaguid), userAgent: options.userAgent }
    if (!admitted) {
      const candidate = Object.hasOwn(
        options.candidates ?? BACKUP_CANDIDATES,
        providerSlugFor(created.aaguid),
      )
      throw backupRefused("provider", {
        ...refusal,
        overQr: candidate && created.authenticatorAttachment === "cross-platform",
      })
    }

    if (sameBackupManager(options.signUpAaguid, { aaguid: created.aaguid, securityKey })) {
      throw backupRefused("same-manager", refusal)
    }

    let read = backupPrfFrom(created)
    let userVerified = created.userVerified
    let chained: PasskeyAssertResult | undefined
    if (!read) {
      const challenge = await options.challengeForChained()
      const again = securityKey
        ? {
            hints: ["security-key"] as const,
            ...(created.transports?.length ? { transports: created.transports } : {}),
          }
        : { hints: posture === "laptop" ? request.hints : undefined }
      chained = await ceremony.assert({
        rpId,
        challenge,
        credentialIds: [created.credentialId],
        ...again,
        ...ending,
        ...salts,
      })
      await options.observe?.({ phase: "chained", result: chained })
      if (chained.credentialId !== created.credentialId) {
        throw backupRefused("other-credential")
      }
      read = backupPrfFrom(chained)
      if (!read) throw backupRefused(securityKey ? "key-no-prf" : "no-prf", refusal)
      userVerified = chained.userVerified
    }
    if (userVerified !== true) throw backupRefused("unverified")

    options.signal?.throwIfAborted()
    return {
      created,
      chained,
      slot: read.slot,
      prfOutput: read.prfOutput,
      securityKey,
      facts: backupCreationFacts(created),
      ...(isNonDiscoverable({ ...created, osFamily: options.userAgent?.osFamily }) && {
        nonDiscoverable: true as const,
      }),
    }
  } catch (err) {
    forgetCredential(rpId, created.credentialId)
    throw markPasskeyWritten(err)
  }
}

export type ExistingBackupAssertionOptions = {
  rpId: string
  signUpCredentialId: string
  tag: string
  challenge: () => Promise<Uint8Array> | Uint8Array
  observe?: CeremonyObserver
  signal?: AbortSignal
}

export type ExistingBackupPasskey = BackupKeyCreation & {
  asserted: PasskeyAssertResult
  settled: PasskeyAssertResult
  facts: BackupPasskeyFacts
}

export async function runExistingBackupAssertion(
  ceremony: PasskeyCeremony,
  options: ExistingBackupAssertionOptions,
): Promise<ExistingBackupPasskey> {
  const { rpId } = options
  const ending = options.signal ? { signal: options.signal } : {}
  const asserted = await ceremony.assert({
    rpId,
    challenge: await options.challenge(),
    ...ending,
    ...(await prfSalts()),
  })
  await options.observe?.({ phase: "asserted", result: asserted })
  if (asserted.credentialId === options.signUpCredentialId) throw existingBackupRefused("sign-up")
  if (decodeUserHandle(asserted.userHandle) !== options.tag)
    throw existingBackupRefused("other-account")
  const read = backupPrfFrom(asserted)
  if (!read) throw existingBackupRefused("no-prf")
  if (asserted.userVerified !== true) throw existingBackupRefused("unverified")
  const settled = await ceremony.assert({
    rpId,
    challenge: await options.challenge(),
    credentialIds: [asserted.credentialId],
    ...ending,
  })
  await options.observe?.({ phase: "chained", result: settled })
  if (settled.credentialId !== asserted.credentialId) throw new WalletError("passkey.unasked")
  const pubkey = await recoverPubkeyFromAssertions(asserted, settled)
  options.signal?.throwIfAborted()
  const transports = impliedKeyTransports(asserted)
  return {
    created: {
      credentialId: asserted.credentialId,
      pubkey,
      transports,
      userHandle: asserted.userHandle ?? new Uint8Array(),
      ...(asserted.backupEligible !== undefined && { backupEligible: asserted.backupEligible }),
    },
    slot: read.slot,
    prfOutput: read.prfOutput,
    securityKey: transports !== undefined,
    asserted,
    settled,
    facts: backupSignInFacts(asserted),
  }
}

function forgetCredential(rpId: string, credentialId: string): void {
  void bestEffort(
    "unknown",
    (async () => {
      const api = (
        globalThis as {
          PublicKeyCredential?: {
            signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void>
          }
        }
      ).PublicKeyCredential
      if (typeof api?.signalUnknownCredential !== "function") return
      await api.signalUnknownCredential({ rpId, credentialId })
    })(),
  )
}

export function discardPasskey(rpId: string, credentialId: string): void {
  forgetCredential(rpId, credentialId)
}

export function renamePasskey(rpId: string, userHandle: Uint8Array, name: string): void {
  void bestEffort(
    "passkey.renameRefused",
    (async () => {
      const api = (
        globalThis as {
          PublicKeyCredential?: {
            signalCurrentUserDetails?: (o: {
              rpId: string
              userId: string
              name: string
              displayName: string
            }) => Promise<void>
          }
        }
      ).PublicKeyCredential
      if (typeof api?.signalCurrentUserDetails !== "function") {
        console.warn("[passkey] rename skipped: this browser has no signalCurrentUserDetails")
        return
      }
      const userId = bytesToBase64Url(userHandle)
      await api.signalCurrentUserDetails({ rpId, userId, name, displayName: name })
      console.info("[passkey] rename signalled", { rpId, name })
    })(),
  )
}

export type PasskeyAssertionOptions = {
  posture: DevicePosture
  rpId: string
  challenge: Uint8Array
  credentialIds?: string[]
  transports?: readonly string[]
  laptopHints?: readonly PasskeyHint[] | null
  misreportsCrossDevice?: boolean
  localAllowed?: boolean
  steerToPhone?: boolean
  securityKey?: boolean
  chosen?: { transports?: readonly string[] }
  observe?: CeremonyObserver
  signal?: AbortSignal
}

export async function runPasskeyAssertion(
  ceremony: PasskeyCeremony,
  options: PasskeyAssertionOptions,
): Promise<PasskeyAssertResult> {
  const steersLocal = options.localAllowed && !options.steerToPhone
  const reported = await ceremony.assert({
    rpId: options.rpId,
    challenge: options.challenge,
    credentialIds: options.credentialIds,
    transports: offerableTransports(options.posture, options.transports, steersLocal),
    hints: signInHintsFor(
      options.posture,
      options.laptopHints,
      steersLocal,
      options.securityKey,
      options.chosen,
    ),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(await prfSalts()),
  })
  await options.observe?.({ phase: "asserted", result: reported })
  const corrected = mislabelledAssertion({
    reportedAttachment: reported.authenticatorAttachment,
    posture: options.posture,
    misreportsCrossDevice: options.misreportsCrossDevice,
  })
  const assertion = corrected ? asCrossDevice(reported) : reported
  checkAssertionRoute(options.posture, assertion.authenticatorAttachment, options.localAllowed)
  return assertion
}

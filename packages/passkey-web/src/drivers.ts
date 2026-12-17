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
import {
  mislabelledAssertion,
  mislabelledCreation,
  safariMislabelsCrossDevice,
  trustsAttachmentLabel,
} from "./browser/passkeyCapabilities.js"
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

/**
 * The ceremony sequences the web fronts run, written once. Every raw result reaches the consumer's
 * `observe` before any check, so a refused ceremony is still recorded. The first passkey's checks
 * run in one order: authenticator class, Safari's label correction, route, provider, the local
 * route's own provider rule, slot, the chained assertion when the evidence is incomplete (held to
 * the credential just made and to the same route), and the gates. The class is read first because
 * the route rule takes it.
 */

export type ObservedCeremony =
  | { phase: "created"; result: PasskeyCreateResult }
  | { phase: "chained" | "asserted"; result: PasskeyAssertResult }

/**
 * Awaited with every raw result before any check on it. A consumer's own lookups and records go
 * here; slow work must not be awaited, since it holds the ceremony. A created result's id must not
 * be kept as account state from here: a creation that then fails asks the authenticator to remove
 * that credential.
 */
export type CeremonyObserver = (event: ObservedCeremony) => void | Promise<void>

export type PasskeyCreationOptions = {
  posture: DevicePosture
  rpId: string
  rpName: string
  userName: string
  /** The route a laptop creation opens on; absent opens on the phone, `null` sends no hints. */
  laptopHints?: readonly PasskeyHint[] | null
  /**
   * The browser's claims about its OS and chip, written into the passkey's handle beside the route
   * this request asks for; absent writes an unknown OS.
   */
  userAgent?: UserAgentInfo
  /**
   * Create on the laptop's own password manager: ask for this device and admit only a `platform`
   * answer from one of `managers`. Absent, a laptop is sent to a phone or a key as always. The
   * value comes from `laptopCreationFor`, probed once for the attempt the sheet showed.
   * `appleKeyAtCreation` says an Apple answer must bring its key with the creation.
   */
  localCreation?: {
    managers: readonly LocalManager[]
    appleWithdrawn?: boolean
    appleKeyAtCreation?: boolean
  }
  /**
   * The creation may call the `create` wrapper the page-start lock kept aside; the Proton Pass pick
   * sets it, and only that pick admits a Proton Pass answer on a laptop.
   */
  extensionAllowed?: true
  /** Provider ids admitted beyond the measured set; a test seam, and empty in production. */
  extraProviders?: readonly string[]
  /** The challenge the chained assertion signs; asked for only when creation left a gap. */
  challengeForChained: () => Promise<Uint8Array> | Uint8Array
  /** Inside the window `safariMislabelsCrossDevice` names, from `currentMisreportsCrossDevice`. */
  misreportsCrossDevice?: boolean
  /** From `currentTrustsAttachmentLabel`; only then may a refusal name the provider that answered. */
  attachmentLabelTrusted?: boolean
  observe?: CeremonyObserver
  /**
   * Ends the creation wherever it is, its follow-up prompt included; see
   * `PasskeyCreateRequest.signal`. A caller whose screen can abandon an attempt passes one: a laptop
   * waits five minutes, and a late answer would otherwise finish an attempt the user had left.
   */
  signal?: AbortSignal
}

export type PasskeyCreation = {
  created: PasskeyCreateResult
  /** The assertion that stood in for an incomplete creation, when one was needed. */
  chained?: PasskeyAssertResult
  slot: PrfSlot
  prfOutput: Uint8Array
  /** A hardware key answered, so this wallet's only copy of the key lives on it. */
  securityKey: boolean
  /** The flag the backup gate passed; false means no other device can ever read the passkey. */
  backupEligible: boolean
  /** The authenticator keeps nothing a browser finds without the credential id. */
  nonDiscoverable?: true
}

/**
 * The provider a refused creation may name as having answered on this device. None where the
 * browser's label can't be trusted, and never a security key, whose local label is a contradiction.
 */
function answeringProvider(
  created: PasskeyCreateResult,
  securityKey: boolean,
  options: PasskeyCreationOptions,
): string | undefined {
  if (!options.attachmentLabelTrusted || options.misreportsCrossDevice) return undefined
  if (refusalKindFor(created.aaguid, securityKey) !== "manager") return undefined
  return createdProviderName(created, securityKey, options.userAgent)
}

/** The provider `created` names, by its id or, for none, by how it answered on this OS. */
const createdProviderName = (
  created: PasskeyCreateResult,
  securityKey: boolean,
  userAgent: UserAgentInfo | undefined,
) => providerNameFor(created.aaguid, { ...created, securityKey, osFamily: userAgent?.osFamily })

/**
 * The line a laptop's refusal adds when Bitwarden's extension answered: it ignores every request
 * field, so only its excluded domains keep it out of the retry. Keyed by id, since a refusal may
 * drop the name.
 */
function bitwardenAdvice(posture: DevicePosture, bitwarden: boolean): Advice | undefined {
  if (posture !== "laptop" || !bitwarden || !extensionAnswersPasskeys("create")) return undefined
  const host = globalThis.location?.hostname
  return host ? { advice: "bitwarden", host } : undefined
}

/** Samsung Pass works only on its own phone, so a laptop's QR refusal points there. */
function samsungPassAdvice(route: CreationRoute, aaguid: string | undefined): Advice | undefined {
  if (providerSlugFor(aaguid) !== "samsung_pass") return undefined
  return route.posture === "laptop" && route.attachment === "cross-platform"
    ? { advice: "samsungPass" }
    : undefined
}

/**
 * Edge saves in Microsoft Password Manager unless the user picks Windows Hello in its prompt, so a
 * refusal of it on a row that admits Windows Hello names that pick.
 */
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

/** On a related origin Bitwarden refuses before it creates anything; that refusal keeps the line. */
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

/** The same response, read as another device's. */
const asCrossDevice = <T extends { authenticatorAttachment?: PasskeyAttachment }>(
  result: T,
): T => ({
  ...result,
  authenticatorAttachment: "cross-platform",
})

/** Create a passkey under the route rule and return the PRF output the account binds to. */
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
  // The credential exists from here on: every failure below leaves it behind.
  try {
    await options.observe?.({ phase: "created", result: reported })
    // Only the creation response carries the transports and the provider id; the chained assertion
    // below carries neither, so both are read here and the class is reused for its evidence.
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
    // Two managers pass beside the allowlist: Windows Hello only where the row names it, never on a
    // phone's route, and Proton Pass where its own rule says.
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
    // A laptop's own passkey must come from a manager the row admits, by a name it reported: the
    // provider gate lets a missing id through, and nothing else defends this binding.
    if (localManagers && !securityKey) {
      const verdict = localProviderVerdict(created.aaguid, localManagers, options.extraProviders)
      if (verdict === "apple") {
        throw laptopRefused(
          options.localCreation?.appleWithdrawn ? "apple-withdrawn" : "apple",
          localManagers,
        )
      }
      if (verdict === "unnamed") {
        // On a row admitting Windows Hello, a Hello without TPM backing is the one admitted
        // manager measured to withhold its id, so the retry names the row's other managers.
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
    // Past the route check the attachment is set: reported and admitted, or corrected.
    const slot = slotForAttachment(created.authenticatorAttachment!)

    let evidence = evidenceOf(created)
    let chained: PasskeyAssertResult | undefined
    if (!isComplete(evidence, slot)) {
      // The follow-up names the credential but not the device, and a corrected answer's passkey may
      // already have synced to this one, so nothing can keep the follow-up on the phone.
      if (corrected) throw creationIncomplete("mislabelled")
      // Likewise on this computer's route where the label can't be trusted, or for Apple where the
      // row says so: a phone may have made the passkey, and the copy just synced here could answer
      // with this Mac's wrong key.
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
      // Some providers only return PRF on an assertion, some evaluate one salt at creation, and
      // some responses carry no readable flags. The assertion has to stand on its own: nothing
      // from the create result is kept.
      const challenge = await options.challengeForChained()
      // A security key that just answered is asked again as itself: its transports send the browser
      // straight back to it, and naming it keeps the sheet off the phone route. A laptop otherwise
      // asks over the routes it created on; a phone names none.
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
      // The request named one credential, but the browser returns whichever answered: a different
      // passkey's key material must never be bound to the public key of the one just made.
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

    // A browser can answer a request it was told to end; an ended creation still returns no keys.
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
      // Read after the gate above, so false is a device-bound passkey the gate exempted.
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

/**
 * The key material, or a refusal the user can act on. Only a total absence is translated: an
 * unreadable backup flag and a value in the wrong slot keep their own refusals. A key gets its own
 * refusal; on this computer's route Apple Passwords gets the Apple refusal, whose retry offers the
 * row's other managers; any other platform passkey keeps `passkey.noPrf`, naming the laptop manager
 * the creation reported, and Windows Hello's and Proton Pass's name the row's others.
 */
function readPrfOrRefuseKey(
  evidence: Evidence,
  slot: PrfSlot,
  answer: {
    securityKey: boolean
    /** Admitted by the row: device-bound by design, so exempt from the backup gate like a key. */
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
  /** The browser's claims: its OS decides the candidates, and the handle records them. */
  userAgent?: UserAgentInfo
  /** Where the settings picker said the backup will live; absent sends a phone's request. */
  choice?: BackupAddChoice
  /** The sign-up passkey's id: a backup in the same manager is lost with it, so it is refused. */
  signUpAaguid?: string
  /** Provider ids admitted beyond the measured set; a test seam, and empty in production. */
  extraProviders?: readonly string[]
  /** A test seam; production reads `BACKUP_CANDIDATES`. */
  candidates?: BackupCandidates
  /** The challenge the chained assertion signs; asked for only when creation returned no PRF. */
  challengeForChained: () => Promise<Uint8Array> | Uint8Array
  observe?: CeremonyObserver
  /** Ends the creation wherever it is, its follow-up prompt included. */
  signal?: AbortSignal
}

export type BackupPasskeyCreation = BackupKeyCreation & {
  created: PasskeyCreateResult
  /** The assertion that read the PRF when the creation returned none. */
  chained?: PasskeyAssertResult
  facts: BackupPasskeyFacts
}

type BackupRequest = {
  hints: readonly PasskeyHint[]
  /** Only Proton Pass's pick reaches the wrapper the page's lock kept aside. */
  extensionAllowed?: true
  /** This device's own manager, as the handle and the deadline read it. */
  local: boolean
}

/**
 * The request a pick asks for. "This computer" names a security key so 1Password's extension stands
 * aside, as a phone's request does; 1Password and Proton Pass name this device alone so the one
 * picked answers. No pick is a phone's request.
 */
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

/**
 * Create a backup passkey and return its PRF output, or refuse it with the credential forgotten.
 * The request follows the pick, and so does the follow-up read when creation returned no PRF: the
 * manager that made the passkey is the one asked to read it. The PRF and the user-verified flag
 * are read from the same response: `hmac-secret` gives an unverified read a different secret.
 */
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
  // No attachment: asking for this device would hide security keys where hints are ignored.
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
      // Saved, then unreadable: no account can use it.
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
    const ua = options.userAgent
    // Another device may have answered where the label isn't trusted: a missing id stays unnamed.
    const labelTrusted =
      ua !== undefined && trustsAttachmentLabel(ua) && !safariMislabelsCrossDevice(ua)
    const refusal = {
      providerName: labelTrusted
        ? createdProviderName(created, securityKey, ua)
        : providerNameFor(created.aaguid),
      userAgent: ua,
    }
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
  /** The sign-up passkey's credential id: the backup picked must be another passkey. */
  signUpCredentialId: string
  /** The account's tag, which a backup made for it carries in its user handle. */
  tag: string
  /** A fresh challenge for each of the two assertions. */
  challenge: () => Promise<Uint8Array> | Uint8Array
  observe?: CeremonyObserver
  /** Ends the pick wherever it is, its second prompt included. */
  signal?: AbortSignal
}

export type ExistingBackupPasskey = BackupKeyCreation & {
  /** The assertion that picked the backup and read its PRF. */
  asserted: PasskeyAssertResult
  /** The second assertion, which settles the backup's public key. */
  settled: PasskeyAssertResult
  facts: BackupPasskeyFacts
}

/**
 * Pick a backup passkey the account already has from the browser's list of passkeys, and read what
 * sealing the master key to it needs: its PRF output, and its public key, which the two assertions'
 * signatures share. An assertion carries no provider id, so the provider and same-manager gates a
 * new backup passes have nothing to read here; the PRF and user-verified gates apply as they do to a
 * new backup. The sign-up passkey is refused, since it can't back itself up, and so is a passkey
 * whose user handle names another account: the master key is never sealed to it.
 */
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
  // An assertion carries no transports: a device-bound answer from another device reads as a key,
  // as a key with nothing recorded for it is read everywhere else.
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

/**
 * Tell the authenticator this credential is not one of ours, which it is expected to answer by
 * deleting it. A failed creation returns nothing, so no account can name the credential it wrote.
 * Deletion cannot be undone and the browser asks the user nothing, so the creation drivers pass the
 * id of the creation in hand, and {@link discardPasskey} one its page made and gave up. Best effort
 * in both directions: browsers without the call do nothing, and whether a key acts on it is
 * unverified.
 */
function forgetCredential(rpId: string, credentialId: string): void {
  // The lookup is inside the guard too: an accessor-shaped API could throw on the read itself,
  // and nothing here may replace the refusal the caller is about to see. The ask goes out at once:
  // the async wrapper only turns a throw into a logged rejection.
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

/**
 * Ask the authenticator to delete a passkey this page created for an account the user gave up before
 * claiming anything with it. Never for a passkey of another page load: it may hold an account.
 */
export function discardPasskey(rpId: string, credentialId: string): void {
  forgetCredential(rpId, credentialId)
}

/**
 * Ask the authenticator to show `name` on the passkey created under `userHandle`. WebAuthn cannot
 * change the handle itself, so the name it carries stays the creation's. Best effort: browsers
 * without the call keep the old label.
 */
export function renamePasskey(rpId: string, userHandle: Uint8Array, name: string): void {
  // The label is cosmetic; nothing here may fail the caller.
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
  /** Constrain the sheet to these credentials; absent leaves the browser's list open. */
  credentialIds?: string[]
  /** What the record says those credentials can be reached over; the posture decides what is sent. */
  transports?: readonly string[]
  laptopHints?: readonly PasskeyHint[] | null
  /**
   * The browser is inside the window `safariMislabelsCrossDevice` names. A laptop's answer is
   * then read as `cross-platform`, this device's own copy among them, since an assertion cannot
   * say which answered; the consumer's anchors decide what it opens.
   */
  misreportsCrossDevice?: boolean
  /** Admit the laptop's own passkey: open the sheet on this device, send no transport restriction,
   *  and let a `platform` answer through the route check. Default false keeps today's rule. */
  localAllowed?: boolean
  /** Steer the sheet to another device (the cross-device hints and transports) whatever
   *  `localAllowed` lets through the route check. */
  steerToPhone?: boolean
  /** The credentials are a hardware key's, as far as the consumer knows: a security key is named
   *  beside the local route, so the sheet keeps that row and a manager's extension stands aside. */
  securityKey?: boolean
  /** The one credential named is the key the user chose; see `signInHintsFor`. */
  chosen?: { transports?: readonly string[] }
  observe?: CeremonyObserver
  /** Ends the assertion wherever it is; see `PasskeyAssertRequest.signal`. */
  signal?: AbortSignal
}

/**
 * One PRF-reading assertion checked against the route. Only the observer is promised the raw
 * result; the return carries the corrected label when the browser mislabels. The caller runs its
 * own checks on it, then `candidatesFrom` for the gates.
 */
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

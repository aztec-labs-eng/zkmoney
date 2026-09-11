import type { PrfSlot } from "@obsidion/core/types"
import type {
  PasskeyAssertResult,
  PasskeyCeremony,
  PasskeyCreateResult,
  PasskeyHint,
} from "../ceremony/passkeyCeremony.js"
import { prfSalts } from "./derivation.js"
import type { DevicePosture } from "./devicePosture.js"
import { evidenceOf, isComplete, prfOutputFor } from "./evidence.js"
import { UnsupportedProviderError } from "./passkeyErrors.js"
import { providerAllowed, providerNameFor, refusalKindFor } from "./passkeyProviders.js"
import {
  checkRoute,
  hintsFor,
  isSecurityKey,
  offerableTransports,
  requestedAttachment,
  slotForAttachment,
} from "./slotRule.js"

/**
 * The two ceremony sequences both web fronts run, written once. Every raw result reaches the
 * consumer's `observe` before any check, so a refused ceremony is still recorded; the checks then
 * run in one order: route, authenticator class, provider, slot, the chained assertion when the
 * evidence is incomplete, and the gates.
 */

export type ObservedCeremony =
  | { phase: "created"; result: PasskeyCreateResult }
  | { phase: "chained" | "asserted"; result: PasskeyAssertResult }

/**
 * Awaited with every raw result before any check on it. A consumer's own lookups and records go
 * here; slow work must not be awaited, since it holds the ceremony.
 */
export type CeremonyObserver = (event: ObservedCeremony) => void | Promise<void>

export type PasskeyCreationOptions = {
  posture: DevicePosture
  rpId: string
  rpName: string
  userName: string
  /** Steering for laptop ceremonies; `null` sends none. */
  laptopHints?: readonly PasskeyHint[] | null
  /** Provider ids admitted beyond the measured set; a test seam, and empty in production. */
  extraProviders?: readonly string[]
  /** The challenge the chained assertion signs; asked for only when creation left a gap. */
  challengeForChained: () => Promise<Uint8Array> | Uint8Array
  observe?: CeremonyObserver
}

export type PasskeyCreation = {
  created: PasskeyCreateResult
  /** The assertion that stood in for an incomplete creation, when one was needed. */
  chained?: PasskeyAssertResult
  slot: PrfSlot
  prfOutput: Uint8Array
  /** A hardware key answered, so this wallet's only copy of the key lives on it. */
  securityKey: boolean
}

/** Create a passkey under the route rule and return the PRF output the account binds to. */
export async function runPasskeyCreation(
  ceremony: PasskeyCeremony,
  options: PasskeyCreationOptions,
): Promise<PasskeyCreation> {
  const { posture, rpId } = options
  const hints = hintsFor(posture, options.laptopHints)
  const salts = await prfSalts()
  const created = await ceremony.create({
    rpId,
    rpName: options.rpName,
    userName: options.userName,
    authenticatorAttachment: requestedAttachment(posture),
    hints,
    ...salts,
  })
  await options.observe?.({ phase: "created", result: created })
  checkRoute(posture, created.authenticatorAttachment, true)
  // Only the creation response carries the transports and the provider id; the chained assertion
  // below carries neither, so both are read here and the class is reused for its evidence.
  const securityKey = isSecurityKey(created)
  if (!providerAllowed(created.aaguid, securityKey, options.extraProviders)) {
    throw new UnsupportedProviderError(refusalKindFor(created.aaguid, securityKey), {
      providerName: providerNameFor(created.aaguid),
      // Only a laptop's sheet can offer a key; a phone's asks for its own passkey.
      keyOfferable: posture === "laptop",
    })
  }
  // The route check leaves exactly the attachment the posture asked for.
  const slot = slotForAttachment(created.authenticatorAttachment ?? requestedAttachment(posture))

  let evidence = evidenceOf(created)
  let chained: PasskeyAssertResult | undefined
  if (!isComplete(evidence, slot)) {
    // Some providers only return PRF on an assertion, some evaluate one salt at creation, and
    // some responses carry no readable flags. The assertion has to stand on its own: nothing
    // from the create result is kept.
    const challenge = await options.challengeForChained()
    chained = await ceremony.assert({
      rpId,
      challenge,
      credentialIds: [created.credentialId],
      hints,
      ...salts,
    })
    await options.observe?.({ phase: "chained", result: chained })
    checkRoute(posture, chained.authenticatorAttachment, true)
    evidence = evidenceOf(chained)
  }

  return {
    created,
    chained,
    slot,
    securityKey,
    prfOutput: prfOutputFor(evidence, slot, securityKey),
  }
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
  observe?: CeremonyObserver
  /** Ends the assertion wherever it is; see `PasskeyAssertRequest.signal`. */
  signal?: AbortSignal
}

/**
 * One PRF-reading assertion checked against the route, returned raw: the caller runs its own
 * checks on it, then `candidatesFrom` for the gates.
 */
export async function runPasskeyAssertion(
  ceremony: PasskeyCeremony,
  options: PasskeyAssertionOptions,
): Promise<PasskeyAssertResult> {
  const assertion = await ceremony.assert({
    rpId: options.rpId,
    challenge: options.challenge,
    credentialIds: options.credentialIds,
    transports: offerableTransports(options.posture, options.transports),
    hints: hintsFor(options.posture, options.laptopHints),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(await prfSalts()),
  })
  await options.observe?.({ phase: "asserted", result: assertion })
  checkRoute(options.posture, assertion.authenticatorAttachment, false)
  return assertion
}

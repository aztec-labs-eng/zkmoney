import type { PrfSlot } from "@obsidion/core/types"
import type {
  PasskeyAssertResult,
  PasskeyCeremony,
  PasskeyCreateResult,
  PasskeyHint,
} from "../ceremony/passkeyCeremony.js"
import { prfSalts } from "./derivation.js"
import type { DevicePosture } from "./devicePosture.js"
import { type Evidence, evidenceOf, isComplete, prfOutputFor } from "./evidence.js"
import { NoPrfError, SecurityKeyNoPrfError, UnsupportedProviderError } from "./passkeyErrors.js"
import { providerAllowed, providerNameFor, refusalKindFor } from "./passkeyProviders.js"
import {
  checkAssertionRoute,
  checkCreationRoute,
  creationHintsFor,
  hintsFor,
  isSecurityKey,
  offerableTransports,
  requestedAttachment,
  signInHintsFor,
  slotForAttachment,
} from "./slotRule.js"

/**
 * The two ceremony sequences both web fronts run, written once. Every raw result reaches the
 * consumer's `observe` before any check, so a refused ceremony is still recorded; the checks then
 * run in one order: authenticator class, route, provider, slot, the chained assertion when the
 * evidence is incomplete, and the gates. The class is read first because the route rule takes it.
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
  const hints = creationHintsFor(posture, options.laptopHints)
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
  // Only the creation response carries the transports and the provider id; the chained assertion
  // below carries neither, so both are read here and the class is reused for its evidence.
  const securityKey = isSecurityKey(created)
  checkCreationRoute(posture, created.authenticatorAttachment, securityKey)
  if (!providerAllowed(created.aaguid, securityKey, options.extraProviders)) {
    throw new UnsupportedProviderError(refusalKindFor(created.aaguid, securityKey), {
      providerName: providerNameFor(created.aaguid),
      keyOfferable: true,
    })
  }
  // The route check refused an unreported attachment, so this is the class that answered.
  const slot = slotForAttachment(created.authenticatorAttachment!)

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
      hints: hintsFor(posture, options.laptopHints),
      ...salts,
    })
    await options.observe?.({ phase: "chained", result: chained })
    checkCreationRoute(posture, chained.authenticatorAttachment, securityKey)
    evidence = evidenceOf(chained)
  }

  return {
    created,
    chained,
    slot,
    securityKey,
    prfOutput: readPrfOrRefuseKey(evidence, slot, securityKey, rpId, created.credentialId),
  }
}

/**
 * The key material, or a refusal a key holder can act on. Only a total absence is translated: an
 * unreadable backup flag and a value in the wrong slot keep their own refusals, and a platform
 * passkey keeps `NoPrfError`.
 *
 * A key that answered with nothing has still written a credential, so this is also the one place
 * that asks the authenticator to take it back. Deletion cannot be undone and the browser asks the
 * user nothing, so the id comes from the creation in hand and from nowhere else.
 */
function readPrfOrRefuseKey(
  evidence: Evidence,
  slot: PrfSlot,
  securityKey: boolean,
  rpId: string,
  credentialId: string,
): Uint8Array {
  try {
    return prfOutputFor(evidence, slot, securityKey)
  } catch (err) {
    if (!securityKey || !(err instanceof NoPrfError)) throw err
    forgetCredential(rpId, credentialId)
    throw new SecurityKeyNoPrfError()
  }
}

/**
 * Tell the authenticator this credential is not one of ours, which it is expected to answer by
 * deleting it. Best effort in both directions: browsers without the call do nothing, and whether a
 * key acts on it is unverified — the refusal always says how to remove it by hand.
 */
function forgetCredential(rpId: string, credentialId: string): void {
  // The lookup is inside the guard too: an accessor-shaped API could throw on the read itself,
  // and nothing here may replace the refusal the caller is about to see.
  try {
    const api = (
      globalThis as {
        PublicKeyCredential?: {
          signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void>
        }
      }
    ).PublicKeyCredential
    if (typeof api?.signalUnknownCredential !== "function") return
    void Promise.resolve(api.signalUnknownCredential({ rpId, credentialId })).catch(() => {})
  } catch {
    // Nothing to do: the refusal and its written cleanup advice stand on their own.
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
    hints: signInHintsFor(options.posture, options.laptopHints),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(await prfSalts()),
  })
  await options.observe?.({ phase: "asserted", result: assertion })
  checkAssertionRoute(options.posture, assertion.authenticatorAttachment)
  return assertion
}

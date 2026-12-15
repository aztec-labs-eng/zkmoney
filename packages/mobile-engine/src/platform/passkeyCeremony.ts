import { diagnosticText, WalletError } from "@obsidion/core/errors"
import {
  authDataFromAttestation,
  backupRefused,
  bytesToHex,
  encodeUserHandle,
  hexToBytes,
  markPasskeyWritten,
  p256FromAuthData,
  parseAttestedAaguid,
  parseAuthenticatorDataFlags,
  readAaguid,
  type PasskeyAssertResult,
  type PasskeyCeremony,
  type PasskeyCreateResult,
} from "@obsidion/passkey-web"
import type {
  PasskeyAssertion,
  PasskeyBackup,
  PasskeyRefused,
  PasskeyRegistration,
  RecordedCreation,
} from "../protocol"
import type { WebKitScope } from "./host"

/**
 * The app opened no passkey sheet, as iOS has not verified that the passkey domain names the app: a
 * fault of the phone, which a sign-up counts under its own code (`isPasskeyUnverified`).
 */
export const passkeyUnverified = () =>
  new WalletError(
    "invariant",
    "the app opened no sheet: iOS has not verified the passkey domain for it",
    { data: { kind: "unverified" } },
  )

/** Whether `e` is the app's refusal for an unverified passkey domain (`passkeyUnverified`). */
export const isPasskeyUnverified = (e: unknown) =>
  e instanceof WalletError && e.code === "invariant" && e.data?.kind === "unverified"

/** A passkey's answer to an assertion, as passkey-web reads one. */
export function assertionResult(answer: PasskeyAssertion): PasskeyAssertResult {
  const authenticatorData = hexToBytes(answer.authenticatorData)
  const { backupEligible, userVerified } = parseAuthenticatorDataFlags(authenticatorData)
  return {
    credentialId: answer.credentialId,
    ...(answer.prfFirst && { prfFirst: hexToBytes(answer.prfFirst) }),
    ...(answer.prfSecond && { prfSecond: hexToBytes(answer.prfSecond) }),
    ...(answer.attachment && { authenticatorAttachment: answer.attachment }),
    backupEligible,
    userVerified,
    signatureDer: hexToBytes(answer.signature),
    authenticatorData,
    clientDataJSON: hexToBytes(answer.clientDataJSON),
    ...(answer.userHandle && { userHandle: hexToBytes(answer.userHandle) }),
  }
}

/**
 * A new passkey's answer, as passkey-web reads one. The key, the flags and the provider's id come
 * from the attestation object, as the browser ceremony reads them when its accessors fail.
 * `transports` tell a security key from a manager.
 */
export function registrationResult(
  answer: PasskeyRegistration,
  userHandle: Uint8Array,
  transports?: string[],
): PasskeyCreateResult {
  const authData = authDataFromAttestation(hexToBytes(answer.attestationObject))
  const pubkey = authData && p256FromAuthData(authData)
  // The account verifies P-256 alone, and a passkey made in iOS is one.
  if (!authData || !pubkey)
    throw new WalletError("invariant", "the new passkey's attestation holds no P-256 key")
  const { backupEligible, userVerified } = parseAuthenticatorDataFlags(authData)
  return {
    credentialId: answer.credentialId,
    pubkey,
    ...(answer.prfFirst && { prfFirst: hexToBytes(answer.prfFirst) }),
    ...(answer.prfSecond && { prfSecond: hexToBytes(answer.prfSecond) }),
    ...(answer.attachment && { authenticatorAttachment: answer.attachment }),
    backupEligible,
    userVerified,
    aaguid: readAaguid(authData),
    attestedAaguid: parseAttestedAaguid(authData),
    transports,
    userHandle,
  }
}

/**
 * The app's passkey sheet, as passkey-web's ceremony (internal-docs/mobile/README.md, "Creating a
 * passkey"). The app picks the challenge and the salts, so the page sends neither, and it reads
 * only the passkey it has just created. With `backup`, it creates a backup passkey where the
 * person picked, which the sign-up passkey's manager refuses. A plain browser has no app.
 */
export function nativeCeremony(
  scope: WebKitScope,
  backup?: PasskeyBackup,
): PasskeyCeremony | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  const ask = async <T extends object>(kind: "create" | "read", body: unknown): Promise<T> => {
    const reply = await handler
      .postMessage({ kind, body: JSON.stringify(body) })
      .catch((cause: unknown) => {
        // The app's own words for why it did not ask, such as no sign-up the user confirmed.
        const why = diagnosticText(cause)
        throw new WalletError("invariant", `the app did not ask for a passkey: ${why}`, { cause })
      })
    // The app replies with JSON text, as it takes the page's: `null` for a closed sheet.
    const answer = JSON.parse(String(reply)) as T | PasskeyRefused | null
    if (!answer) throw new WalletError("aborted", "the passkey sheet was closed")
    if ("refused" in answer) {
      if (answer.refused === "unverified") throw passkeyUnverified()
      if (answer.refused === "excluded") throw backupRefused("same-manager")
      throw new WalletError("passkey.noScreenLock", "the app opened no sheet: no screen lock")
    }
    return answer
  }
  return {
    async create(request) {
      const userHandle = encodeUserHandle(request.userName, request.provenance)
      const answer = await ask<PasskeyRegistration>("create", {
        userName: request.userName,
        userHandle: bytesToHex(userHandle),
        ...(backup && { backup }),
      })
      // The passkey exists from here on, so a refusal says so.
      try {
        // A sign-up's passkey takes none, so its route reads as it always has.
        return registrationResult(answer, userHandle, backup && answer.transports)
      } catch (e) {
        throw markPasskeyWritten(e)
      }
    },
    async assert(request) {
      const [credentialId, ...others] = request.credentialIds ?? []
      if (!credentialId || others.length > 0)
        throw new WalletError("invariant", "the app reads only the passkey it has just created")
      return assertionResult(await ask<PasskeyAssertion>("read", { credentialId }))
    },
  }
}

/** A recorded creation, replayed for a build that cannot ask iOS. */
export function recordedCeremony(record: RecordedCreation): PasskeyCeremony {
  return {
    create: async () => registrationResult(record.created, hexToBytes(record.userHandle)),
    async assert() {
      if (!record.read) throw new WalletError("invariant", "the recording holds no read of its PRF")
      return assertionResult(record.read)
    },
  }
}

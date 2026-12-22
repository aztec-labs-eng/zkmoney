import { p256 } from "@noble/curves/p256"
import type { SigningReport } from "@obsidion/front-core"
import type { SignChallengeOptions, WebAuthnSignResult } from "@obsidion/sdk"
import { signedDigest, type PasskeyAssertResult, type PasskeyCeremony } from "@obsidion/passkey-web"
import { WalletError } from "@obsidion/core/errors"
import type { WalletPasskeys } from "../../lib/passkeyTelemetry"

export async function signatureMatchesKey(
  result: WebAuthnSignResult,
  pubkey: Uint8Array,
): Promise<boolean> {
  const point = new Uint8Array(65)
  point[0] = 0x04
  point.set(pubkey, 1)
  return p256.verify(result.signature, await signedDigest(result), point, { format: "compact" })
}

export interface SigningSteering {
  transports(): Promise<{ transports: readonly string[]; inferred: boolean } | undefined>
  learned(assertion: PasskeyAssertResult): void
  refused(): void
}

export type SigningPasskeys = Pick<WalletPasskeys, "tracker" | "activeSigningFlow">

export function makeWebauthnSignFn(
  passkeys: SigningPasskeys,
  ceremony: PasskeyCeremony,
  rpId: string,
  credentialId: string,
  pubkey: Uint8Array,
  steering?: SigningSteering,
  signing?: SigningReport,
): (challenge: Buffer, opts?: SignChallengeOptions) => Promise<WebAuthnSignResult> {
  return async (challenge: Buffer, opts?: SignChallengeOptions) => {
    const flow = passkeys.activeSigningFlow()
    signing?.start()
    let result: WebAuthnSignResult
    try {
      const steer = await steering?.transports()
      result = await passkeys.tracker.track({ ceremony: "approve_tx", flow }, async (own) => {
        let assertion: PasskeyAssertResult
        try {
          assertion = await own(ceremony).assert({
            rpId,
            challenge: new Uint8Array(challenge),
            credentialIds: [credentialId],
            ...(steer ? { transports: steer.transports } : {}),
            ...(opts?.signal ? { signal: opts.signal } : {}),
          })
        } catch (e) {
          if (steer?.inferred) steering?.refused()
          throw e
        }
        steering?.learned(assertion)
        const signed: WebAuthnSignResult = {
          signature: p256.Signature.fromDER(assertion.signatureDer)
            .normalizeS()
            .toCompactRawBytes(),
          authenticatorData: assertion.authenticatorData,
          clientDataJSON: assertion.clientDataJSON,
        }
        if (!(await signatureMatchesKey(signed, pubkey))) {
          throw new WalletError("passkey.signerKeyMismatch")
        }
        return signed
      })
    } catch (e) {
      signing?.end(true)
      throw e
    }
    signing?.end()
    return result
  }
}

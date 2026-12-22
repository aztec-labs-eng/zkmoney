import { p256 } from "@noble/curves/p256"
import { WalletError, bestEffortSync } from "@obsidion/core/errors"
import { bytesToHex, hexToBytes } from "./bytes.js"
import type { PasskeyAssertResult } from "./passkeyCeremony.js"

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))
}

export async function signedDigest(
  assertion: Pick<PasskeyAssertResult, "authenticatorData" | "clientDataJSON">,
): Promise<Uint8Array> {
  const cdjHash = await sha256(assertion.clientDataJSON)
  const payload = new Uint8Array(assertion.authenticatorData.length + cdjHash.length)
  payload.set(assertion.authenticatorData, 0)
  payload.set(cdjHash, assertion.authenticatorData.length)
  return sha256(payload)
}

export async function candidatePubkeys(assertion: PasskeyAssertResult): Promise<string[]> {
  const digest = await signedDigest(assertion)
  const signature = p256.Signature.fromDER(assertion.signatureDer)
  const candidates: string[] = []
  for (const recoveryBit of [0, 1]) {
    bestEffortSync(
      "unknown",
      () => {
        const point = signature.addRecoveryBit(recoveryBit).recoverPublicKey(digest)
        candidates.push(bytesToHex(point.toRawBytes(false).slice(1)))
      },
      undefined,
    )
  }
  return candidates
}

export async function recoverPubkeyFromAssertions(
  first: PasskeyAssertResult,
  second: PasskeyAssertResult,
): Promise<Uint8Array> {
  const a = await candidatePubkeys(first)
  const b = new Set(await candidatePubkeys(second))
  const shared = a.filter((hex) => b.has(hex))
  if (shared.length !== 1) {
    throw new WalletError(
      "passkey.keyUnrecovered",
      `Public-key recovery is ambiguous (${shared.length} shared candidates); ` +
        "assertions must come from the same credential over different payloads",
    )
  }
  return hexToBytes(shared[0]!)
}

import { describe, expect, it } from "vitest"
import { ed25519 } from "@noble/curves/ed25519"
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "viem"
import fixture from "./fixtures/account-proof-v1.json"
import { signCardAccountProof } from "../../src/engine/card/authority"
import { cardChallengeBytes, type CardAuthChallenge } from "../../src/engine/card/wire"

describe("card account authority wire v1", () => {
  it("uses the exact shared challenge hash through the existing passkey adapter", async () => {
    const bytes = cardChallengeBytes(fixture.challenge as CardAuthChallenge)
    expect(new TextDecoder().decode(bytes)).toBe(fixture.canonical)
    expect(bytesToHex(sha256(bytes))).toBe(fixture.challengeHash)
    const authKey = Uint8Array.from(Buffer.from(fixture.challenge.key, "base64"))
    const signature = Uint8Array.from(Buffer.from(fixture.authSignature, "base64"))
    expect(ed25519.verify(signature, bytes, authKey)).toBe(true)
    expect(ed25519.verify(signature, new Uint8Array([...bytes, 0]), authKey)).toBe(false)
    const proof = await signCardAccountProof(
      {
        key: fixture.proof.key as { qx: `0x${string}`; qy: `0x${string}` },
        sign: async (challenge) => {
          expect(challenge).toBe(fixture.challengeHash)
          return {
            ...fixture.proof.auth,
            r: fixture.proof.auth.r as `0x${string}`,
            s: fixture.proof.auth.s as `0x${string}`,
            authenticatorData: fixture.proof.auth.authenticatorData as `0x${string}`,
            challengeIndex: BigInt(fixture.proof.auth.challengeIndex),
            typeIndex: BigInt(fixture.proof.auth.typeIndex),
          }
        },
      },
      fixture.challenge as CardAuthChallenge,
    )
    expect(proof).toEqual(fixture.proof)
  })
})

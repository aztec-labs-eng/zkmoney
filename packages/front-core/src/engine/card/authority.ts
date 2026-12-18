import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "viem"
import type { AccountPasskey } from "../../oxide/accountSignature"
import { cardChallengeBytes, type CardAuthChallenge } from "./wire"

/** Exact browser assertion evidence. The gateway independently checks current chain membership. */
export interface CardAccountProof {
  version: 1
  scheme: "webauthn-p256"
  key: { qx: string; qy: string }
  auth: {
    r: string
    s: string
    authenticatorData: string
    clientDataJSON: string
    challengeIndex: string
    typeIndex: string
  }
}

/** Uses the installed wallet passkey's existing signing path, including low-S normalization. */
export async function signCardAccountProof(
  passkey: AccountPasskey,
  challenge: CardAuthChallenge,
): Promise<CardAccountProof> {
  const assertion = await passkey.sign(bytesToHex(sha256(cardChallengeBytes(challenge))))
  return {
    version: 1,
    scheme: "webauthn-p256",
    key: passkey.key,
    auth: {
      ...assertion,
      challengeIndex: assertion.challengeIndex.toString(),
      typeIndex: assertion.typeIndex.toString(),
    },
  }
}

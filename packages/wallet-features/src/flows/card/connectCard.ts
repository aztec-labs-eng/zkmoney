import { deriveCardAuth } from "@obsidion/sdk/card"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  cardBase64,
  cardDigest,
  cardJSONBytes,
  cardDecodeBase64,
  signCardAccountProof,
  type createCardGateway,
  type CardSession,
} from "@obsidion/front-core/headless"
import type { AccountPasskey } from "@obsidion/front-core/headless"

/** Fresh devices discover authority through a retained passkey before they select an auth profile. */
export async function connectCard(
  gateway: Pick<
    ReturnType<typeof createCardGateway>,
    "challenge" | "authority" | "recoverSalt" | "session"
  >,
  input: { program: string; account: string; masterSecret: Fr; passkey: AccountPasskey },
  signal?: AbortSignal,
): Promise<{ session: CardSession; signer: ReturnType<typeof deriveCardAuth> }> {
  const initial = deriveCardAuth(input.masterSecret, { profile: "initial_v1" })
  let signer = initial
  try {
    const challengeFor = (
      purpose: "bind" | "session" | "recover",
      generation: string,
      payload: unknown,
      key = initial.publicKey,
    ) =>
      gateway.challenge(
        {
          purpose,
          program: input.program,
          account: input.account,
          key: cardBase64(key),
          generation,
          payloadDigest: cardDigest(cardJSONBytes(payload)),
        },
        signal,
      )
    const discovery = await challengeFor("recover", "0", ["authority"])
    const authority = await gateway.authority(
      discovery.challenge,
      discovery.signature,
      await signCardAccountProof(input.passkey, discovery.challenge),
      signal,
    )
    if (authority.status === "bound" && authority.profile === "rotated_v2") {
      const recovery = await challengeFor("recover", authority.authVersion, [
        "recover",
        authority.generationId,
      ])
      const recovered = await gateway.recoverSalt(
        recovery.challenge,
        recovery.signature,
        await signCardAccountProof(input.passkey, recovery.challenge),
        authority.generationId,
        signal,
      )
      const salt = cardDecodeBase64(recovered.salt)
      try {
        signer = deriveCardAuth(input.masterSecret, { profile: "rotated_v2", salt })
      } finally {
        salt.fill(0)
      }
      initial.destroy()
    }
    const login = await challengeFor(
      authority.status === "unbound" ? "bind" : "session",
      authority.status === "unbound" ? "0" : authority.authVersion,
      [],
      signer.publicKey,
    )
    const proof =
      authority.status === "unbound"
        ? await signCardAccountProof(input.passkey, login.challenge)
        : undefined
    const session = await gateway.session(login.challenge, login.signature, signer, proof, signal)
    return { session, signer }
  } catch (error) {
    initial.destroy()
    signer.destroy()
    throw error
  }
}

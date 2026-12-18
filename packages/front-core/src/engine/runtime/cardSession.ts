import { service } from "./service"
import { cardBase64, cardDigest, cardJSONBytes } from "../card/wire"
import type { CardSession, CardSigner, createCardGateway } from "../card/gateway"

/** Refreshes the signed card session before expiry. Queries retain their identity across refreshes. */
export function createCardSession(
  gateway: ReturnType<typeof createCardGateway>,
  input: { initial: CardSession; signer: CardSigner; account: string; program: string },
) {
  let initial: CardSession | undefined = input.initial
  const session = service(
    "card.session",
    {
      from: [],
      retry: "manual",
      refreshAfterMs: (current: CardSession) => Math.max(1, current.expiresIn - 30) * 1000,
    },
    async (_, signal) => {
      let current = initial
      initial = undefined
      if (!current) {
        const challenge = await gateway.challenge(
          {
            purpose: "session",
            program: input.program,
            account: input.account,
            key: cardBase64(input.signer.publicKey),
            generation: input.initial.authVersion,
            payloadDigest: cardDigest(cardJSONBytes([])),
          },
          signal,
        )
        current = await gateway.session(
          challenge.challenge,
          challenge.signature,
          input.signer,
          undefined,
          signal,
        )
      }
      return current
    },
  )
  return session
}

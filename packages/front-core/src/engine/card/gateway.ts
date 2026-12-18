import { WalletError } from "../errors"
import { Buffer } from "buffer"
import { ed25519 } from "@noble/curves/ed25519"
import {
  cardBase64,
  cardChallengeBytes,
  cardIntentBytes,
  type CardAuthChallenge,
  type CardChallengeInput,
  type CardSignedIntent,
} from "./wire"

export interface CardSession {
  token: string
  expiresIn: number
  holderId: string
  authVersion: string
  generationId: string
  generation: string
  profile: "initial_v1" | "rotated_v2"
}
export interface CardOperation {
  operation: string
  status: string
}
export interface CardSigner {
  publicKey: Uint8Array
  sign(bytes: Uint8Array): Uint8Array
}
export interface CardGatewayConfig {
  url: string
  audience: string
  chain: string
  program: string
  signingPublicKey: Uint8Array
}
export type CardAuthority =
  | { status: "unbound" }
  | {
      status: "bound"
      holderId: string
      authVersion: string
      generationId: string
      generation: string
      profile: "initial_v1" | "rotated_v2"
    }

/** HTTP transport never retries a mutation. Its caller retains the signed intent for reconciliation. */
export function createCardGateway(
  config: CardGatewayConfig,
  fetcher: typeof fetch,
  now: () => number,
) {
  const base = new URL(config.url)
  if (
    base.protocol !== "https:" &&
    !(base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname))
  ) {
    throw new WalletError("invariant", "card_gateway_requires_https")
  }
  const request = async <T>(
    method: string,
    path: string,
    body?: unknown,
    token?: string,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (!/^\/card\/[A-Za-z0-9/_-]+$/.test(path))
      throw new WalletError("invariant", "invalid_card_route")
    const response = await fetcher(new URL(path, base), {
      method,
      signal,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!response.ok)
      throw new WalletError("card.requestFailed", undefined, {
        data: { status: String(response.status) },
      })
    return response.json() as Promise<T>
  }
  const validate = (c: CardAuthChallenge, signature: string) => {
    if (
      c.version !== 1 ||
      c.audience !== config.audience ||
      c.chain !== config.chain ||
      c.program !== config.program ||
      !/^[0-9]{1,20}$/.test(c.expires) ||
      BigInt(c.expires) <= BigInt(Math.floor(now() / 1000)) ||
      !ed25519.verify(
        Uint8Array.from(Buffer.from(signature, "base64")),
        cardChallengeBytes(c),
        config.signingPublicKey,
      )
    ) {
      throw new WalletError("card.invalidChallenge")
    }
  }
  return {
    async challenge(input: CardChallengeInput, signal?: AbortSignal) {
      const result = await request<{ challenge: CardAuthChallenge; signature: string }>(
        "POST",
        "/card/auth/challenge",
        input,
        undefined,
        signal,
      )
      validate(result.challenge, result.signature)
      if (
        Object.entries(input).some(
          ([key, value]) => result.challenge[key as keyof CardAuthChallenge] !== value,
        )
      )
        throw new WalletError("card.invalidChallenge")
      return result
    },
    authority(
      challenge: CardAuthChallenge,
      serverSignature: string,
      proof: unknown,
      signal?: AbortSignal,
    ) {
      validate(challenge, serverSignature)
      return request<CardAuthority>(
        "POST",
        "/card/auth/authority",
        { challenge, serverSignature, proof },
        undefined,
        signal,
      )
    },
    recoverSalt(
      challenge: CardAuthChallenge,
      serverSignature: string,
      proof: unknown,
      generation: string,
      signal?: AbortSignal,
    ) {
      validate(challenge, serverSignature)
      return request<{ salt: string }>(
        "POST",
        "/card/auth/rotation/recover",
        { challenge, serverSignature, proof, generation },
        undefined,
        signal,
      )
    },
    session(
      challenge: CardAuthChallenge,
      serverSignature: string,
      signer: CardSigner,
      proof?: unknown,
      signal?: AbortSignal,
    ) {
      validate(challenge, serverSignature)
      if (cardBase64(signer.publicKey) !== challenge.key)
        throw new WalletError("card.invalidChallenge")
      return request<CardSession>(
        "POST",
        "/card/auth/session",
        {
          challenge,
          serverSignature,
          signature: cardBase64(signer.sign(cardChallengeBytes(challenge))),
          proof,
        },
        undefined,
        signal,
      )
    },
    operationFor(path: string, requestRef: string, session: CardSession, signal?: AbortSignal) {
      const route = Buffer.from(path)
        .toString("base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
      return request<CardOperation>(
        "GET",
        `/card/operations/by-request/${route}/${requestRef}`,
        undefined,
        session.token,
        signal,
      )
    },
    read<T>(path: string, session: CardSession, signal?: AbortSignal) {
      return request<T>("GET", path, undefined, session.token, signal)
    },
    signIntent(
      method: "POST" | "PUT",
      path: string,
      session: CardSession,
      signer: CardSigner,
      requestRef: string,
      payload: unknown,
      expires: string,
    ): CardSignedIntent {
      const intent = {
        requestRef,
        payload: cardBase64(Buffer.from(JSON.stringify(payload))),
        signature: "",
        expires,
      }
      return {
        ...intent,
        signature: cardBase64(
          signer.sign(cardIntentBytes(method, path, session.holderId, session.authVersion, intent)),
        ),
      }
    },
    submit(
      method: "POST" | "PUT",
      path: string,
      session: CardSession,
      intent: CardSignedIntent,
      signal?: AbortSignal,
    ) {
      return request<CardOperation>(method, path, intent, session.token, signal)
    },
  }
}

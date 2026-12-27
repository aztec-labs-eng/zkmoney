import { z } from "zod"
import { WalletError, type ErrorCode } from "../errors"
import { Buffer } from "buffer"
import { ed25519 } from "@noble/curves/ed25519"
import {
  cardBase64,
  cardDigest,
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

const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/)
const base64 = (bytes: number, minimum = bytes) =>
  z.string().refine((text) => {
    if (text.length > 4 * Math.ceil(bytes / 3)) return false
    const decoded = Buffer.from(text, "base64")
    return (
      decoded.length >= minimum && decoded.length <= bytes && decoded.toString("base64") === text
    )
  })
const authorityFields = {
  holderId: z.string().min(1),
  authVersion: decimal,
  generationId: z.string().min(1),
  generation: decimal,
  profile: z.enum(["initial_v1", "rotated_v2"]),
}
const sessionSchema = z.object({
  ...authorityFields,
  token: z.string().min(1),
  expiresIn: z.number().int().positive().max(900),
})
const authoritySchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unbound") }),
  z.object({ status: z.literal("bound"), ...authorityFields }),
])
export const cardOperationSchema = z.object({
  operation: z.string().min(1),
  status: z.string().min(1),
})
export const cardOperationStatusSchema = z.object({ status: z.string().min(1) })
/** Candidate native profile only. A co-signature is an approval, never evidence of token delivery. */
export const cardWithdrawalOperationSchema = z
  .object({
    id: z.uuid(),
    status: z.enum([
      "reserved",
      "signing",
      "signed",
      "unknown",
      "included",
      "complete",
      "cancelled",
    ]),
    withdrawal: z
      .object({
        encodingVersion: z.literal(1),
        intent: base64(331),
        cosignature: base64(64),
        keyRevision: base64(256, 1),
      })
      .optional(),
  })
  .refine((value) => !value.withdrawal || ["signed", "unknown"].includes(value.status))
export type CardWithdrawalOperation = z.infer<typeof cardWithdrawalOperationSchema>
const receiptSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("operation"),
    operation: z.string().min(1),
    status: z.string().min(1),
    intentDigest: base64(32),
  }),
  z.object({
    kind: z.literal("not_accepted"),
    accepted: z.literal(false),
    authoritative: z.literal(true),
    error: z.literal("intent_expired"),
    intentDigest: base64(32),
  }),
  z.object({ kind: z.literal("unresolved"), intentDigest: base64(32) }),
])
const challengeSchema = z.object({
  challenge: z.object({
    version: z.literal(1),
    purpose: z.enum(["bind", "session", "rotate", "recover"]),
    audience: z.string().min(1),
    program: z.string().min(1),
    chain: z.string().min(1),
    account: base64(20),
    key: base64(32),
    generation: decimal,
    payloadDigest: base64(32),
    nonce: z.string().min(1).max(256),
    expires: decimal,
  }),
  signature: base64(64),
})

/** HTTP transport never retries a mutation. Its caller retains the signed intent for reconciliation. */
export function createCardGateway(
  config: CardGatewayConfig,
  fetcher: typeof fetch,
  now: () => number,
) {
  const base = new URL(config.url)
  if (
    base.pathname !== "/" ||
    base.search !== "" ||
    base.hash !== "" ||
    (base.protocol !== "https:" &&
      !(base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname)))
  ) {
    throw new WalletError("invariant", "card_gateway_requires_https")
  }
  const request = async <T>(
    schema: z.ZodType<T>,
    method: string,
    path: string,
    body?: unknown,
    token?: string,
    signal?: AbortSignal,
    invalidResponse: ErrorCode = "card.requestFailed",
  ): Promise<T> => {
    if (!/^\/card\/[A-Za-z0-9/_-]+$/.test(path))
      throw new WalletError("invariant", "invalid_card_route")
    try {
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
      if (!response.ok) {
        throw new WalletError("card.requestFailed", undefined, {
          data: { status: String(response.status) },
        })
      }
      const parsed = schema.safeParse(await response.json())
      if (!parsed.success) throw new WalletError(invalidResponse)
      return parsed.data
    } catch (error) {
      if (error instanceof WalletError) throw error
      throw new WalletError("card.requestFailed")
    }
  }

  const validate = (c: CardAuthChallenge, signature: string) => {
    let verified = false
    try {
      verified = ed25519.verify(
        Uint8Array.from(Buffer.from(signature, "base64")),
        cardChallengeBytes(c),
        config.signingPublicKey,
      )
    } catch {
      throw new WalletError("card.invalidChallenge")
    }
    if (
      c.version !== 1 ||
      c.audience !== config.audience ||
      c.chain !== config.chain ||
      c.program !== config.program ||
      !/^[0-9]{1,20}$/.test(c.expires) ||
      BigInt(c.expires) <= BigInt(Math.floor(now() / 1000)) ||
      !verified
    ) {
      throw new WalletError("card.invalidChallenge")
    }
  }
  return {
    async challenge(input: CardChallengeInput, signal?: AbortSignal) {
      const result = await request(
        challengeSchema,
        "POST",
        "/card/auth/challenge",
        input,
        undefined,
        signal,
        "card.invalidChallenge",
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
      return request(
        authoritySchema,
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
      return request(
        z.object({ salt: base64(32) }),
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
      return request(
        sessionSchema,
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
      return request(
        cardOperationSchema,
        "GET",
        `/card/operations/by-request/${route}/${requestRef}`,
        undefined,
        session.token,
        signal,
      )
    },
    async resolve(
      original: {
        method: "POST" | "PUT"
        path: string
        authVersion: string
        intent: CardSignedIntent
      },
      session: CardSession,
      signal?: AbortSignal,
    ) {
      const receipt = await request(
        receiptSchema,
        "POST",
        "/card/operations/resolve",
        original,
        session.token,
        signal,
      )
      const digest = cardDigest(
        cardIntentBytes(
          original.method,
          original.path,
          session.holderId,
          original.authVersion,
          original.intent,
        ),
      )
      if (receipt.intentDigest !== digest) throw new WalletError("card.intentConflict")
      return receipt
    },
    read<T>(path: string, session: CardSession, schema: z.ZodType<T>, signal?: AbortSignal) {
      return request(schema, "GET", path, undefined, session.token, signal)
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
      return request(cardOperationSchema, method, path, intent, session.token, signal)
    },
  }
}

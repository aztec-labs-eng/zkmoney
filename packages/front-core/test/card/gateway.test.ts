import { cardStateSchema } from "../../src/engine/card/state"
import { describe, expect, it } from "vitest"
import { ed25519 } from "@noble/curves/ed25519"
import {
  cardWithdrawalOperationSchema,
  createCardGateway,
  type CardGatewayConfig,
  type CardSession,
} from "../../src/engine/card/gateway"
import {
  cardBase64,
  cardDigest,
  cardChallengeBytes,
  cardIntentBytes,
  type CardAuthChallenge,
} from "../../src/engine/card/wire"

const serverSeed = new Uint8Array(32).fill(1)
const clientSeed = new Uint8Array(32).fill(2)
const signer = {
  publicKey: ed25519.getPublicKey(clientSeed),
  sign: (bytes: Uint8Array) => ed25519.sign(bytes, clientSeed),
}
const config: CardGatewayConfig = {
  url: "https://card.example",
  audience: "wallet",
  chain: "31337",
  program: "program",
  signingPublicKey: ed25519.getPublicKey(serverSeed),
}
const challenge: CardAuthChallenge = {
  version: 1,
  purpose: "session",
  audience: "wallet",
  chain: "31337",
  program: "program",
  account: cardBase64(new Uint8Array(20)),
  key: cardBase64(signer.publicKey),
  generation: "1",
  payloadDigest: cardBase64(new Uint8Array(32)),
  nonce: "nonce",
  expires: "200",
}
const session: CardSession = {
  token: "secret",
  expiresIn: 900,
  holderId: "holder",
  authVersion: "1",
  generationId: "generation",
  generation: "1",
  profile: "initial_v1",
}

describe("card gateway transport", () => {
  it("accepts a matching server-signed challenge", async () => {
    const fetcher = (async () =>
      Response.json({
        challenge,
        signature: cardBase64(ed25519.sign(cardChallengeBytes(challenge), serverSeed)),
      })) as typeof fetch
    const gateway = createCardGateway(config, fetcher, () => 100_000)
    await expect(gateway.challenge(challenge)).resolves.toMatchObject({ challenge })
  })
  it.each(["audience", "chain", "program", "generation", "key", "expires"] as const)(
    "rejects a signed challenge with a changed %s",
    async (field) => {
      const changed = { ...challenge, [field]: field === "expires" ? "90" : "wrong" }
      const fetcher = (async () =>
        Response.json({
          challenge: changed,
          signature: cardBase64(ed25519.sign(cardChallengeBytes(changed), serverSeed)),
        })) as typeof fetch
      const gateway = createCardGateway(config, fetcher, () => 100_000)
      await expect(gateway.challenge(challenge)).rejects.toMatchObject({
        code: "card.invalidChallenge",
      })
    },
  )
  it("signs exact intent bytes and preserves a pending operation instead of reporting success", async () => {
    let sent: RequestInit | undefined
    const fetcher = (async (_url, init) => {
      sent = init
      return Response.json({ operation: "op-1", status: "pending" })
    }) as typeof fetch
    const gateway = createCardGateway(config, fetcher, () => 100_000)
    const intent = gateway.signIntent(
      "PUT",
      "/card/cards/card-1/lock",
      session,
      signer,
      "request-1",
      { locked: true, expectedRevision: "0" },
      "150",
    )
    expect(
      ed25519.verify(
        Uint8Array.from(Buffer.from(intent.signature, "base64")),
        cardIntentBytes("PUT", "/card/cards/card-1/lock", "holder", "1", intent),
        signer.publicKey,
      ),
    ).toBe(true)
    expect(
      ed25519.verify(
        Uint8Array.from(Buffer.from(intent.signature, "base64")),
        cardIntentBytes("PUT", "/card/cards/card-2/lock", "holder", "1", intent),
        signer.publicKey,
      ),
    ).toBe(false)
    await expect(
      gateway.submit("PUT", "/card/cards/card-1/lock", session, intent),
    ).resolves.toEqual({ operation: "op-1", status: "pending" })
    expect(sent?.redirect).toBe("error")
    expect(sent?.cache).toBe("no-store")
    expect(new Headers(sent?.headers).get("Authorization")?.split(" ")[1]).toBe(session.token)
  })
  it("does not retry an ambiguous mutation or expose response diagnostics", async () => {
    let calls = 0
    const gateway = createCardGateway(
      config,
      (async () => {
        calls++
        return new Response("private provider error", { status: 503 })
      }) as typeof fetch,
      () => 100_000,
    )
    const intent = gateway.signIntent(
      "POST",
      "/card/disputes",
      session,
      signer,
      "same-request",
      {},
      "150",
    )
    await expect(gateway.submit("POST", "/card/disputes", session, intent)).rejects.toMatchObject({
      code: "card.requestFailed",
      data: { status: "503" },
    })
    expect(calls).toBe(1)
  })
})

it("rejects a matching challenge signed with an untrusted key", async () => {
  const gateway = createCardGateway(
    config,
    (async () =>
      Response.json({
        challenge,
        signature: cardBase64(
          ed25519.sign(cardChallengeBytes(challenge), new Uint8Array(32).fill(9)),
        ),
      })) as typeof fetch,
    () => 100_000,
  )
  await expect(gateway.challenge(challenge)).rejects.toMatchObject({
    code: "card.invalidChallenge",
  })
})
it.each([
  async () => {
    throw new Error("private network diagnostics")
  },
  async () => new Response("<html>private diagnostics</html>"),
  async () => Response.json({ operation: 23, status: "pending" }),
])("maps transport or malformed operation responses to a wallet error", async (fetcher) => {
  const gateway = createCardGateway(config, fetcher as typeof fetch, () => 100_000)
  await expect(
    gateway.read(
      "/card/operations/op",
      session,
      (
        await import("../../src/engine/card/gateway")
      ).cardOperationSchema,
    ),
  ).rejects.toMatchObject({ code: "card.requestFailed" })
})
it("rejects malformed signature lengths with a typed challenge error", async () => {
  const gateway = createCardGateway(
    config,
    (async () => Response.json({ challenge, signature: "AA==" })) as typeof fetch,
    () => 100_000,
  )
  await expect(gateway.challenge(challenge)).rejects.toMatchObject({
    code: "card.invalidChallenge",
  })
})

it("matches historical-version receipts to exact saved signed intent bytes", async () => {
  const current = { ...session, authVersion: "2" }
  const gateway = createCardGateway(
    config,
    (async (_url, init) => {
      const original = JSON.parse(String(init?.body))
      expect(original.authVersion).toBe("1")
      return Response.json({
        kind: "not_accepted",
        accepted: false,
        authoritative: true,
        error: "intent_expired",
        intentDigest: cardDigest(
          cardIntentBytes(
            original.method,
            original.path,
            session.holderId,
            original.authVersion,
            original.intent,
          ),
        ),
      })
    }) as typeof fetch,
    () => 100_000,
  )
  const intent = gateway.signIntent("PUT", "/card/caps", session, signer, "original", {}, "90")
  await expect(
    gateway.resolve({ method: "PUT", path: "/card/caps", authVersion: "1", intent }, current),
  ).resolves.toMatchObject({ kind: "not_accepted", accepted: false })
})

it("preserves separate requested, local, and confirmed caps at the HTTP boundary", async () => {
  const state = {
    holderStatus: "active",
    cards: [],
    vaults: [],
    caps: { revision: "2", perTransaction: "300", perDay: "400", processorStatus: "pending" },
    capsEffective: { perTransaction: "100", perDay: "200" },
    capsConfirmed: { revision: "1", perTransaction: "500", perDay: "600" },
  }
  const gateway = createCardGateway(
    config,
    (async () => Response.json(state)) as typeof fetch,
    () => 100_000,
  )
  await expect(gateway.read("/card/state", session, cardStateSchema)).resolves.toEqual(state)
})

const withdrawalId = "00000000-0000-4000-8000-000000000001"
const approval = {
  encodingVersion: 1,
  intent: cardBase64(new Uint8Array(331)),
  cosignature: cardBase64(new Uint8Array(64)),
  keyRevision: cardBase64(new TextEncoder().encode("opaque-key-revision")),
}
it("reads a native co-signature as signed approval without treating it as completed withdrawal", async () => {
  const fetcher = (async () =>
    Response.json({ id: withdrawalId, status: "signed", withdrawal: approval })) as typeof fetch
  const gateway = createCardGateway(config, fetcher, () => 100_000)
  const result = await gateway.read(
    `/card/operations/${withdrawalId}`,
    session,
    cardWithdrawalOperationSchema,
  )
  expect(result.status).toBe("signed")
  expect(result.withdrawal).toEqual(approval)
})
it.each([
  { ...approval, encodingVersion: 2 },
  { ...approval, cosignature: cardBase64(new Uint8Array(65)) },
  { ...approval, intent: cardBase64(new Uint8Array(332)) },
  { ...approval, keyRevision: "7" },
  { ...approval, keyRevision: cardBase64(new Uint8Array(257)) },
])("rejects unsupported native approval wire data", async (withdrawal) => {
  const gateway = createCardGateway(
    config,
    (async () => Response.json({ id: withdrawalId, status: "signed", withdrawal })) as typeof fetch,
    () => 100_000,
  )
  await expect(
    gateway.read(`/card/operations/${withdrawalId}`, session, cardWithdrawalOperationSchema),
  ).rejects.toMatchObject({ code: "card.requestFailed" })
})
it.each(["reserved", "signing", "included", "complete", "cancelled"])(
  "accepts status-only %s without releasing an approval",
  (status) => {
    expect(
      cardWithdrawalOperationSchema.parse({ id: withdrawalId, status }).withdrawal,
    ).toBeUndefined()
    expect(
      cardWithdrawalOperationSchema.safeParse({ id: withdrawalId, status, withdrawal: approval })
        .success,
    ).toBe(false)
  },
)

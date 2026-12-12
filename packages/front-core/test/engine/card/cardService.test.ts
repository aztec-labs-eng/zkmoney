// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  createCardService,
  CardServiceError,
  PROOF_HEADER,
  type CardEndpoints,
} from "../../../src/engine/card/cardService"

const endpoints: CardEndpoints = {
  cardApi: "http://card-api.test/",
  cosigner: "http://cosigner.test",
  vaultManager: "http://vault-manager.test",
}
const proof = { address: "0xa", nonce: "0x1", expiry: "100", signature: "0xff" }

type Seen = { url: string; method: string; headers: Record<string, string>; body?: string }

function fake(answer: (seen: Seen) => { status: number; body?: unknown } | Error) {
  const seen: Seen[] = []
  const service = createCardService({
    endpoints,
    proof: async () => proof,
    fetch: async (url, init) => {
      const call = { url, ...init }
      seen.push(call)
      const out = answer(call)
      if (out instanceof Error) throw out
      return {
        status: out.status,
        text: async () => (out.body === undefined ? "" : JSON.stringify(out.body)),
      }
    },
  })
  return { service, seen }
}

describe("card service client", () => {
  it("sends the proof in the body of a POST and in a header of a GET", async () => {
    const { service, seen } = fake(() => ({ status: 200, body: { cards: [], transactions: [] } }))
    await service.overview()
    await service.lock("card 1")
    expect(seen[0]).toMatchObject({ url: "http://card-api.test/me", method: "GET" })
    expect(JSON.parse(seen[0]!.headers[PROOF_HEADER]!)).toEqual(proof)
    expect(seen[1]!.url).toBe("http://card-api.test/cards/card%201/lock")
    expect(JSON.parse(seen[1]!.body!)).toEqual({ proof })
  })

  it("posts the Vault keys to the Vault Manager and the co-signature request to the Co-signer", async () => {
    const { service, seen } = fake((s) =>
      s.url.endsWith("/keys")
        ? { status: 200, body: { verified: true } }
        : {
            status: 200,
            body: { amountBaseUnits: "5", expiry: "9", nonce: "0x2", signature: ["0x1"] },
          },
    )
    expect(
      await service.storeVaultKeys({
        vault: "0xv",
        instance: "ab",
        controllerSalt: "0x3",
        keys: {},
        profile: { perTxnCents: "1", perDayCents: "2", cards: [], salt: "0x4" },
      }),
    ).toEqual({ verified: true })
    expect((await service.cosign({ vault: "0xv", amount: "5", to: "0xa" })).nonce).toBe("0x2")
    expect(seen.map((s) => s.url)).toEqual([
      "http://vault-manager.test/vaults/keys",
      "http://cosigner.test/withdrawals/cosign",
    ])
    expect(JSON.parse(seen[1]!.body!)).toEqual({ vault: "0xv", amount: "5", to: "0xa", proof })
  })

  it("reads a 202 from issue as a card that the provider has not issued yet", async () => {
    const { service } = fake(() => ({
      status: 202,
      body: { cardId: "c", status: "issue_pending", last4: null },
    }))
    expect(await service.issueCard()).toMatchObject({ status: "issue_pending" })
  })

  it("posts the application with the identity proof", async () => {
    const { service, seen } = fake(() => ({
      status: 200,
      body: { applicationId: "1", status: "pending" },
    }))
    await service.apply({
      application: { firstName: "Ada" },
      identityProof: { pass: true, age: 30, nationality: "GB", documentCountry: "GB" },
    })
    expect(seen[0]!.url).toBe("http://card-api.test/applications")
    expect(JSON.parse(seen[0]!.body!)).toMatchObject({
      application: { firstName: "Ada" },
      identityProof: { pass: true },
      proof,
    })
  })

  it("passes the session id of a card secrets call in a header", async () => {
    const { service, seen } = fake(() => ({
      status: 200,
      body: { encryptedPan: { iv: "a", data: "b" } },
    }))
    await service.secrets("c1", "SESSION")
    expect(seen[0]!.headers["x-session-id"]).toBe("SESSION")
  })

  it.each([
    [401, "proof_refused"],
    [403, "not_allowed"],
    [404, "not_allowed"],
    [409, "conflict"],
    [422, "invalid"],
    [402, "invalid"],
    [503, "unavailable"],
  ])("maps status %i to %s", async (status, code) => {
    const { service } = fake(() => ({ status, body: { error: "why", message: "words" } }))
    const error = await service
      .cosign({ vault: "v", amount: "1", to: "0xa" })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CardServiceError)
    expect(error).toMatchObject({ code, status, reason: "why", message: "words" })
  })

  it("maps a lost connection to the network code", async () => {
    const { service } = fake(() => new Error("down"))
    await expect(service.overview()).rejects.toMatchObject({ code: "network" })
  })

  it("maps an answer that is no JSON to an unknown failure", async () => {
    const service = createCardService({
      endpoints,
      proof: async () => proof,
      fetch: async () => ({ status: 200, text: async () => "<html>" }),
    })
    await expect(service.overview()).rejects.toMatchObject({ code: "unknown" })
  })
})

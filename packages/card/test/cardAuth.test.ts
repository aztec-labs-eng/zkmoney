import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { Schnorr, SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import { deriveCardAuthKey, requestField, requestMessage, signRequest } from "../src/cardAuth"
import { CardClient } from "../src/cardClient"

const MSK = new Fr(12345n)
const BODY = '{"a":1}'
const AT = 1_700_000_000_000

describe("card auth key and request signing", () => {
  it("derives the pinned public key from the account secret", async () => {
    expect((await deriveCardAuthKey(MSK)).pub).toEqual({
      x: "0x075fc0d4eae309b343a6503e6fd85a249ddc9e6970d28ff8a03095d19a37f53b",
      y: "0x18d122749cbdce435a8e1f13ac840d0886a25d54f7f367584bf033182ee790a8",
    })
  })

  it("builds the pinned request text and field", async () => {
    const text = await requestMessage("POST", "/apply", AT, BODY)
    expect(text).toBe(
      "POST\n/apply\n1700000000000\n015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862",
    )
    expect((await requestField(text)).toString()).toBe(
      "0x00f3b06e2696d022e7dc2f1d21b735a6218cb37a3753de2a91742d1567492d45",
    )
  })

  it("signs a request so that the card auth public key verifies it", async () => {
    const key = await deriveCardAuthKey(MSK)
    const h = await signRequest(key, "0xabc", "POST", "/apply", AT, BODY)
    expect(h["x-card-account"]).toBe("0xabc")
    expect(h["x-card-time"]).toBe(String(AT))
    expect(h["x-card-sig"]).toMatch(/^[0-9a-f]{128}$/)
    const field = await requestField(await requestMessage("POST", "/apply", AT, BODY))
    const pub = new Point(Fr.fromHexString(key.pub.x), Fr.fromHexString(key.pub.y), false)
    const sig = new SchnorrSignature(Buffer.from(h["x-card-sig"], "hex"))
    expect(await new Schnorr().verifySignature(field, pub, sig)).toBe(true)
    const other = await requestField(await requestMessage("POST", "/apply", AT + 1, BODY))
    expect(await new Schnorr().verifySignature(other, pub, sig)).toBe(false)
  })
})

describe("CardClient", () => {
  it("sends signed headers and a JSON body, and leaves bind unsigned", async () => {
    const key = await deriveCardAuthKey(MSK)
    const seen: { url: string; init: RequestInit }[] = []
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      return new Response(JSON.stringify({ status: "pending" }), { status: 200 })
    }) as unknown as typeof fetch
    const client = new CardClient({
      baseUrl: "http://card.test/",
      account: "0xabc",
      key,
      fetch: fake,
      now: () => AT,
    })
    await client.application()
    await client.bind(key.pub, "0xproof")
    const [signed, bind] = seen
    expect(signed?.url).toBe("http://card.test/application")
    const headers = signed?.init.headers as Record<string, string>
    expect(headers["x-card-account"]).toBe("0xabc")
    expect(headers["x-card-sig"]).toMatch(/^[0-9a-f]{128}$/)
    expect((bind?.init.headers as Record<string, string>)["x-card-sig"]).toBeUndefined()
    expect(JSON.parse(String(bind?.init.body))).toMatchObject({ account: "0xabc" })
  })

  it("throws a coded error for a refusal and for no answer", async () => {
    const key = await deriveCardAuthKey(MSK)
    const refuse = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch
    const drop = (async () => {
      throw new TypeError("offline")
    }) as unknown as typeof fetch
    const a = new CardClient({ account: "0x1", key, fetch: refuse })
    const b = new CardClient({ account: "0x1", key, fetch: drop })
    await expect(a.cards()).rejects.toMatchObject({ code: "card.refused", data: { status: "403" } })
    await expect(b.cards()).rejects.toMatchObject({ code: "card.unreachable" })
  })
})

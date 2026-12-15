// Shared vector with zkmoney-card `user_api.ts` `cardAuthHeader`: the Card System accepts what the wallet signs.
import { describe, expect, it } from "vitest"
import { cardApi, cardAuthHeader } from "../../../src/flows/card/cardApi"

const SEED = Buffer.from("c8456c8ff787dee0d59c22bf88fc5836c1b90b39822412984f22ad9bd62a6221", "hex")

describe("card API", () => {
  it("signs the shared vector", () => {
    expect(
      cardAuthHeader(SEED, "POST", "/v1/apply", '{"kycRef":"k","acceptedTerms":"yes"}', 1800000000),
    ).toBe(
      "b8eb9518d2cef886e98819dc748215277640ac327d7399262ffd797dfb2bede5.1800000000.4e424d533d84eee471b572cb1d2382ea9d1cf5175ff22a07f71599b58f5355dccdf479943f3c04d1cb731a4d53a021c0699bba1ab2136fafaa285d0f06cea204",
    )
  })

  it("sends the signature with the exact body it signed", async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const api = cardApi({
      apiUrl: "https://card.test",
      cosignerUrl: "https://cosign.test",
      seed: SEED,
      now: () => 1800000000,
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init })
        return new Response("{}", { status: 200 })
      }) as typeof fetch,
    })
    await api.apply("k")
    expect(seen[0]!.url).toBe("https://card.test/v1/apply")
    expect((seen[0]!.init.headers as Record<string, string>)["X-Card-Auth"]).toBe(
      "b8eb9518d2cef886e98819dc748215277640ac327d7399262ffd797dfb2bede5.1800000000.4e424d533d84eee471b572cb1d2382ea9d1cf5175ff22a07f71599b58f5355dccdf479943f3c04d1cb731a4d53a021c0699bba1ab2136fafaa285d0f06cea204",
    )
  })
})

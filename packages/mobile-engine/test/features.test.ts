/** The features the page boots with, by the web wallet's rule, over an in-memory store. */
import type { Features } from "@obsidion/config-client"
import { describe, expect, it } from "vitest"
import { readFeatures } from "../src/app/features"

const PROFILE_URL = "https://cdn.mock.example/profiles/v6/current.json"
const EXPECTED = { profileId: "prod-v6", network: "mainnet" } as const

/** prod-v6's Across entry, with one chain called `name`. */
const documentWith = (name: string) => ({
  schemaVersion: "1",
  ...EXPECTED,
  features: {
    across: {
      apiUrl: "https://app.across.to/api",
      multicallHandler: "0x0F7Ae28dE1C8532170AD4ee566B5801485c13a0E",
      spokePool: "0x5c7BCd6E7De5423a257D81B442095A1a6ced35C5",
      oxide: { exit: "fea-across-v6" },
      chains: [
        {
          chainId: 8453,
          name,
          etaMinutes: 2,
          rpcUrl: "https://mainnet.base.org",
          in: [{ symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }],
          out: [{ symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }],
          contracts: ["0x09aea4b2242abC8bb4BB78D537A67a245A7bEC64"],
        },
      ],
    },
  },
})
const LIVE = documentWith("Base")
const BAKED = documentWith("Base, as baked")

type Answer = Response | "offline"
const store = (answer: Answer) =>
  (async () => {
    if (answer === "offline") throw new TypeError("network down")
    return answer
  }) as typeof fetch
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const chainsOf = (features: Features) => features.across?.chains.map((chain) => chain.name) ?? []

describe("the page's features", () => {
  it.each<[string, Answer, unknown, string[]]>([
    ["the served document over the build's copy", json(LIVE), BAKED, ["Base"]],
    ["the build's copy when the store is offline", "offline", BAKED, ["Base, as baked"]],
    ["the build's copy when the store fails", json({}, 503), BAKED, ["Base, as baked"]],
    ["none when the store is offline and the build baked none", "offline", undefined, []],
    ["none when the store has no document", json({}, 404), BAKED, []],
    ["none for another profile's document", json({ ...LIVE, profileId: "staging-v6" }), BAKED, []],
    ["none for a document it cannot read", json({ schemaVersion: "1" }), BAKED, []],
  ])("boots on %s", async (_, answer, baked, chains) => {
    const input = { profileUrl: PROFILE_URL, expected: EXPECTED, baked, fetchImpl: store(answer) }
    expect(chainsOf(await readFeatures(input, { warn() {} }))).toEqual(chains)
  })
})

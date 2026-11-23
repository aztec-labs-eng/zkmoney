/**
 * A link is shared short when it carries a seed: on the zk.money apex for its network once the apex
 * routes short links, and on the front's own origins before then.
 */
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  paylinkRowShareUrl,
  paylinkRowUrl,
  paylinkShareUrl,
  shortRequestUrl,
  type ShortLinkDeps,
} from "../src/shortLinks"

const SEED = Uint8Array.of(1, 2, 3)
const deps = (linkHost: boolean): ShortLinkDeps => ({
  origin: "https://wallet.test",
  linkHost,
  requestOrigin: (network) => `https://${network}.request.test`,
  linkFragment: (kind, seed) => `${kind}-${seed.join(".")}`,
  decodePaylinkInline: (fragment) => {
    if (fragment === "unseeded") return {}
    if (fragment !== "seeded") throw new Error("not a paylink")
    return { seed: SEED }
  },
})

describe("short links", () => {
  it("shares a seeded paylink on the apex once it routes short links", () => {
    expect(paylinkShareUrl(deps(true), "seeded", Network.MAINNET)).toBe(
      "https://zk.money/p#paylink-1.2.3",
    )
    expect(paylinkShareUrl(deps(true), "seeded", Network.TESTNET)).toBe(
      "https://staging.zk.money/p#paylink-1.2.3",
    )
    expect(shortRequestUrl(deps(true), SEED, Network.MAINNET)).toBe(
      "https://zk.money/r#request-1.2.3",
    )
  })

  it("shares on the front's origins while the apex doesn't route short links", () => {
    expect(paylinkShareUrl(deps(false), "seeded", Network.MAINNET)).toBe(
      "https://wallet.test/link#paylink-1.2.3",
    )
    expect(shortRequestUrl(deps(false), SEED, Network.TESTNET)).toBe(
      "https://testnet.request.test/request#request-1.2.3",
    )
  })

  it("shares a link with no seed, or one that doesn't decode, in full", () => {
    expect(paylinkShareUrl(deps(true), "unseeded", Network.MAINNET)).toBe(
      "https://wallet.test/link#unseeded",
    )
    const stored = paylinkRowUrl(deps(true), "garbled")
    expect(stored).toBe("https://wallet.test/link#garbled")
    expect(paylinkRowShareUrl(deps(true), stored, Network.MAINNET)).toBe(stored)
    expect(paylinkRowShareUrl(deps(true), "https://wallet.test/link#seeded", Network.MAINNET)).toBe(
      "https://zk.money/p#paylink-1.2.3",
    )
  })
})

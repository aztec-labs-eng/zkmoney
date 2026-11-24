/**
 * A link is shared short when it carries a seed: on the zk.money apex for its network once the apex
 * routes short links, and on the front's own origins before then.
 */
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { LinkOrigins } from "@obsidion/front-core/headless"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import {
  paylinkRowShareUrl,
  paylinkRowUrl,
  paylinkShareUrl,
  shortRequestUrl,
} from "../../src/engine/shortLinks"

const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)
/** Paylinks the SDK's codec encoded, one carrying `SEED` and one without a seed. */
const SEEDED =
  "2QEDqAECAgAEWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACwUBB1ggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA0IBwNYIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHCdhAUAABAgMEBQYHCAkKCwwNDg8"
const UNSEEDED =
  "2QEDpwECAgAEWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACwUBB1ggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA0IBwNYIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH"
const PAYLINK = encodeLinkFragment(LinkKind.Paylink, SEED)
const REQUEST = encodeLinkFragment(LinkKind.Request, SEED)

const links = (linkHost: boolean): LinkOrigins => ({
  origin: "https://wallet.test",
  linkHost,
  emailLocked: false,
  requestOrigin: (network) => `https://${network}.request.test`,
})

describe("short links", () => {
  it("shares a seeded paylink on the apex once it routes short links", () => {
    expect(paylinkShareUrl(links(true), SEEDED, Network.MAINNET)).toBe(
      `https://zk.money/p#${PAYLINK}`,
    )
    expect(paylinkShareUrl(links(true), SEEDED, Network.TESTNET)).toBe(
      `https://staging.zk.money/p#${PAYLINK}`,
    )
    expect(shortRequestUrl(links(true), SEED, Network.MAINNET)).toBe(
      `https://zk.money/r#${REQUEST}`,
    )
  })

  it("shares on the front's origins while the apex doesn't route short links", () => {
    expect(paylinkShareUrl(links(false), SEEDED, Network.MAINNET)).toBe(
      `https://wallet.test/link#${PAYLINK}`,
    )
    expect(shortRequestUrl(links(false), SEED, Network.TESTNET)).toBe(
      `https://testnet.request.test/request#${REQUEST}`,
    )
  })

  it("shares a link with no seed, or one that doesn't decode, in full", () => {
    expect(paylinkShareUrl(links(true), UNSEEDED, Network.MAINNET)).toBe(
      `https://wallet.test/link#${UNSEEDED}`,
    )
    const stored = paylinkRowUrl(links(true), "garbled")
    expect(stored).toBe("https://wallet.test/link#garbled")
    expect(paylinkRowShareUrl(links(true), stored, Network.MAINNET)).toBe(stored)
    expect(
      paylinkRowShareUrl(links(true), `https://wallet.test/link#${SEEDED}`, Network.MAINNET),
    ).toBe(`https://zk.money/p#${PAYLINK}`)
  })
})

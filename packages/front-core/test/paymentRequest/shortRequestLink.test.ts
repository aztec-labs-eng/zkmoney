// @vitest-environment node
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  bundledLinkLocator,
  bytesToBase64Url,
  LinkKind,
  randomLinkKey,
  sealLinkPayload,
} from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { resolveShortRequest } from "../../src/index.js"

const BYTES = Uint8Array.from([1, 2, 3, 4])

/** A node whose logs under every tag are `logs`, each a payload as a locator's log holds it. */
const node = (...logs: Fr[][]) => ({
  getPrivateLogsByTags: async () => [
    logs.map((payload, i) => ({
      logData: [Fr.ZERO, ...payload],
      txHash: { toString: () => `0x0${i}` },
      blockNumber: i + 1,
      nullifiers: [],
    })),
  ],
})

describe("resolveShortRequest", () => {
  const key = randomLinkKey()

  it("finds nothing until the link's announce lands", async () => {
    expect(await resolveShortRequest(node() as never, bundledLinkLocator, key.seed)).toBeUndefined()
  })

  it("gives the request the link's key signed, as a fragment", async () => {
    const announced = node(sealLinkPayload(LinkKind.Request, key, BYTES))
    expect(await resolveShortRequest(announced as never, bundledLinkLocator, key.seed)).toBe(
      bytesToBase64Url(BYTES),
    )
  })

  it("ignores what another key announced under the link, so a holder cannot redirect it", async () => {
    const other = sealLinkPayload(LinkKind.Request, randomLinkKey(), Uint8Array.from([9]))
    expect(
      await resolveShortRequest(node(other) as never, bundledLinkLocator, key.seed),
    ).toBeUndefined()
  })
})

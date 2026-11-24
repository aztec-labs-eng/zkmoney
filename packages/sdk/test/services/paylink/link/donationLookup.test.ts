import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { computeSiloedPrivateLogFirstField } from "@aztec-labs/stdlib/hash"
import { encodeDonationLocatorPayload } from "../../../../src/services/paylink/link/donationPayload.js"
import {
  lookUpDonation,
  PINNED_LINK_LOCATOR_ADDRESS,
  pinnedLinkLogTag,
} from "../../../../src/services/paylink/link/donationLookup.js"
import { LinkKind } from "../../../../src/services/paylink/link/linkFragment.js"
import {
  linkLocatorAddresses,
  linkSecret,
  linkTag,
  randomLinkKey,
  sealLinkPayload,
} from "../../../../src/services/paylink/link/linkPayloads.js"
import { pinnedLinkLocator } from "../../../../src/services/paylink/link/pinnedLinkLocator.js"

const LINK = {
  recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
  title: "SEAL",
  terms: "https://example.org/terms",
} as const

const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`

/** A node holding `logs` under `tag`, as aztec_getPrivateLogsByTags answers over JSON. */
function nodeWith(tag: bigint, logs: { fields: Fr[]; blockNumber: number }[]) {
  const asked: unknown[] = []
  const fetch = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    const body = JSON.parse(init.body) as { method: string; params: [{ tags: string[] }] }
    asked.push({ method: body.method, tags: body.params[0].tags, key: init.headers["x-api-key"] })
    const found = body.params[0].tags[0] === word(tag) ? logs : []
    const result = [
      found.map(({ fields, blockNumber }) => ({
        logData: [word(tag), ...fields.map((field) => field.toString())],
        blockNumber,
      })),
    ]
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }))
  }) as unknown as typeof globalThis.fetch
  return { node: { url: "https://node.test", apiKey: "key", fetch }, asked }
}

describe("lookUpDonation", () => {
  it("tags the pinned locator's log exactly as the Aztec client does", async () => {
    const [address] = await linkLocatorAddresses(pinnedLinkLocator)
    expect(PINNED_LINK_LOCATOR_ADDRESS).toBe(BigInt(address!.toString()))
    const { seed } = randomLinkKey()
    const tag = await linkTag(await linkSecret(LinkKind.Donation, seed))
    const siloed = await computeSiloedPrivateLogFirstField(address!, tag)
    expect(word(pinnedLinkLogTag(LinkKind.Donation, seed))).toBe(siloed.toString())
  })

  it("opens the link's first payload its key signed, with the API key", async () => {
    const key = randomLinkKey()
    const other = randomLinkKey()
    const payload = encodeDonationLocatorPayload(LINK)
    const { node, asked } = nodeWith(pinnedLinkLogTag(LinkKind.Donation, key.seed), [
      { fields: sealLinkPayload(LinkKind.Donation, other, payload), blockNumber: 1 },
      {
        fields: sealLinkPayload(
          LinkKind.Donation,
          key,
          encodeDonationLocatorPayload({ ...LINK, title: "Later" }),
        ),
        blockNumber: 9,
      },
      { fields: sealLinkPayload(LinkKind.Donation, key, payload), blockNumber: 5 },
    ])
    expect(await lookUpDonation(node, key.seed)).toEqual(LINK)
    expect(asked).toEqual([
      {
        method: "aztec_getPrivateLogsByTags",
        tags: [word(pinnedLinkLogTag(LinkKind.Donation, key.seed))],
        key: "key",
      },
    ])
  })

  it("is undefined before the announce lands, and throws when the node refuses", async () => {
    const { node } = nodeWith(1n, [])
    expect(await lookUpDonation(node, randomLinkKey().seed)).toBeUndefined()
    const refusing = {
      url: "https://node.test",
      fetch: (async () => new Response("", { status: 403 })) as unknown as typeof fetch,
    }
    await expect(lookUpDonation(refusing, randomLinkKey().seed)).rejects.toThrow("403")
  })
})

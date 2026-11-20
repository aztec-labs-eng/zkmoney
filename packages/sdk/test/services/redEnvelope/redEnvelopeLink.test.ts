import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  decodeDoublerInline,
  encodeDoublerInline,
} from "../../../src/services/doubler/doublerLinkCodec.js"
import { doublerLinkOfSeed } from "../../../src/services/doubler/shortDoubler.js"
import { LinkKind, linkSecret } from "../../../src/services/paylink/link/linkLocator.js"
import {
  decodeRedEnvelopeInline,
  decodeRedEnvelopeLocatorPayload,
  encodeRedEnvelopeInline,
  encodeRedEnvelopeLocatorPayload,
  redEnvelopeLinkOfSeed,
} from "../../../src/services/redEnvelope/redEnvelopeLink.js"
import type { RedEnvelopeLink } from "../../../src/services/redEnvelope/types.js"

const SEED = Uint8Array.from({ length: 16 }, (_, i) => i)
const ENVELOPE_INVALID = expect.objectContaining({ code: "redEnvelope.invalidLink" })
const DOUBLER_INVALID = expect.objectContaining({ code: "doubler.invalidLink" })

const makeLink = (overrides: Partial<RedEnvelopeLink> = {}): RedEnvelopeLink => ({
  secret: Fr.random(),
  classId: Fr.random(),
  chainId: 11155111,
  rollupVersion: 4127419662,
  ...overrides,
})

const fields = (link: RedEnvelopeLink) => ({
  secret: link.secret.toString(),
  classId: link.classId.toString(),
  chainId: link.chainId,
  rollupVersion: link.rollupVersion,
  seed: link.seed,
})

describe("redEnvelopeLink", () => {
  it("round-trips a link and its locator payload", () => {
    const link = makeLink({ seed: SEED })
    expect(fields(decodeRedEnvelopeInline(encodeRedEnvelopeInline(link)))).toEqual(fields(link))
    const payload = encodeRedEnvelopeLocatorPayload(link)
    expect(fields(decodeRedEnvelopeLocatorPayload(payload, link.secret, SEED))).toEqual(
      fields(link),
    )
  })

  it("never decodes as a doubler link, nor a doubler link as an envelope", () => {
    const link = makeLink()
    expect(() => decodeDoublerInline(encodeRedEnvelopeInline(link))).toThrow(DOUBLER_INVALID)
    expect(() => decodeRedEnvelopeInline(encodeDoublerInline(link))).toThrow(ENVELOPE_INVALID)
  })

  it("derives an envelope's secret under its own kind", async () => {
    const locator = { classId: Fr.random(), chainId: 1, rollupVersion: 2 }
    const envelope = await redEnvelopeLinkOfSeed(SEED, locator)
    expect(envelope.secret.toString()).toBe(
      (await linkSecret(LinkKind.RedEnvelope, SEED)).toString(),
    )
    expect(envelope.secret.equals((await doublerLinkOfSeed(SEED, locator)).secret)).toBe(false)
  })
})

/**
 * A red envelope link reuses the doubler's link shape and codec under its own kind, so the two never decode as each
 * other.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractService } from "@obsidion/contracts"
import { LinkKind } from "../paylink/link/linkLocator.js"
import {
  decodeDoublerInline,
  decodeDoublerLocatorPayload,
  encodeDoublerInline,
  encodeDoublerLocatorPayload,
  type DoublerLocatorPayload,
} from "../doubler/doublerLinkCodec.js"
import { doublerLinkOfSeed, resolveShortDoubler } from "../doubler/shortDoubler.js"
import type { RedEnvelopeLink } from "./types.js"

export const encodeRedEnvelopeInline = (link: RedEnvelopeLink): string =>
  encodeDoublerInline(link, LinkKind.RedEnvelope)

/** A full envelope link's fragment back into the link. Any malformed input, a doubler's included, throws. */
export const decodeRedEnvelopeInline = (fragment: string): RedEnvelopeLink =>
  decodeDoublerInline(fragment, LinkKind.RedEnvelope)

export const encodeRedEnvelopeLocatorPayload = (link: DoublerLocatorPayload): Uint8Array =>
  encodeDoublerLocatorPayload(link, LinkKind.RedEnvelope)

export const decodeRedEnvelopeLocatorPayload = (
  bytes: Uint8Array,
  secret: RedEnvelopeLink["secret"],
  seed: Uint8Array,
): RedEnvelopeLink => decodeDoublerLocatorPayload(bytes, secret, seed, LinkKind.RedEnvelope)

/** The full link of an envelope its sender kept the seed of: no chain lookup. */
export const redEnvelopeLinkOfSeed = (
  seed: Uint8Array,
  locator: DoublerLocatorPayload,
): Promise<RedEnvelopeLink> => doublerLinkOfSeed(seed, locator, LinkKind.RedEnvelope)

/** The link a short envelope link's seed stands for; undefined until the opening tx lands. */
export const resolveShortRedEnvelope = (
  deps: {
    node: Pick<AztecNode, "getPrivateLogsByTags">
    contractService: Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">
  },
  seed: Uint8Array,
): Promise<RedEnvelopeLink | undefined> => resolveShortDoubler(deps, seed, LinkKind.RedEnvelope)

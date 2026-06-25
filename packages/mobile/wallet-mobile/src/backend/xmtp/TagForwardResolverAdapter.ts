/**
 * Mobile-side adapter that fulfills front-core's `ITagForwardResolver` for
 * the XMTP transfer receiver pipeline.
 *
 * Resolution chain:
 *
 *   1. Local first: check `ContactStorage.findByTag(senderTag)`. If the
 *      sender is a known contact (the common case for payments between
 *      people who have already messaged each other), return the cached
 *      L2 address. Zero network calls.
 *   2. Fallback: hit `TagService.resolveL2(senderTag, rollupId)` against
 *      ens-gateway. This is the path for first-time incoming transfers
 *      from a stranger whose tag the user has not encountered.
 *
 * Why this is safe even if ContactStorage is stale:
 * `TokenService.consumeTransferEventAndVerifyClaims` cryptographically
 * confirms that `claims.sender` (the L2 address we return here) matches
 * the on-chain `TransferEvent.from`. If our local cache is stale and we
 * return the wrong L2 address, the verifier will return `false` and the
 * receiver will eventually reject — never accept the wrong sender. The
 * cache hit is purely an optimization on the hot path.
 *
 * `TagService.resolveL2` can also report a *retired* tag (`{ retired:
 * true, successor }`). For v1 we treat retired tags as `null` (unknown)
 * — the receiver maps that to `rejected("sender-tag-unknown")`. Following
 * the redirect to the successor tag is a follow-up.
 */

import type { ITagForwardResolver } from "@obsidion/front-core"
import type { ContactStorage, TagService } from "@obsidion/front-core"

export class TagForwardResolverAdapter implements ITagForwardResolver {
  constructor(
    private readonly contactStorage: ContactStorage,
    private readonly tagService: TagService,
  ) {}

  async resolveL2(tag: string, rollupId: string): Promise<{ l2Address: string } | null> {
    // 1. Local-first: known contact lookup.
    try {
      const contact = await this.contactStorage.findByTag(tag)
      if (contact?.address && (contact.addressKind ?? "aztec-l2") === "aztec-l2") {
        // ContactStorage's `address` is the L2 address only for L2-kind contacts.
        // Pending handshake rows may have a tag but their address is an XMTP
        // handle, so they must fall through to the authoritative resolver.
        return { l2Address: contact.address }
      }
    } catch {
      // ContactStorage shouldn't throw on read, but if it does we still
      // try the network fallback below.
    }

    // 2. Network fallback.
    const result = await this.tagService.resolveL2(tag, rollupId)
    if ("retired" in result) return null
    return { l2Address: result.l2Address }
  }
}

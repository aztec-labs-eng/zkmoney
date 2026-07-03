/**
 * Mobile-side adapter that fulfills front-core's `ITagForwardResolver` for the
 * XMTP transfer receiver pipeline.
 *
 * Sender verification always consults the oxide Registry — there is NO local
 * contact-cache fast path. A stale, reallocated, or squatted cached tag must
 * never vouch for an incoming transfer; the contact cache stays display-only.
 * `TokenService.verifyTransferClaims` (via the receiver) then cryptographically
 * confirms the resolved L2 address against the on-chain `TransferEvent.from`, so
 * a wrong resolution can only cause a rejection, never accept a fraudulent
 * sender.
 *
 * The Registry resolver returns a rich discriminated union; this adapter narrows
 * it to the `{ l2Address } | null` contract `TransferReceiver` consumes:
 *   - `resolved`    → `{ l2Address }`
 *   - `notFound`    → null (permanent reject — the tag is unregistered)
 *   - `staleRollup` → null (permanent reject — record on a dead rollup, matching
 *                     the legacy server-side 404 → null)
 *   - transport throw    → rethrow (the receiver defers + retries next poll)
 *   - `TagValidationError` → null (an invalid claimed tag is a permanent reject,
 *                     not a retryable transport error)
 */

import type { ITagForwardResolver, RegistryTagResolution } from "@obsidion/front-core"
import type { ContactStorage, TagService } from "@obsidion/front-core"
import { TagValidationError } from "@obsidion/front-core"
import { resolveTagViaRegistry } from "../../platform/oxide/registryTagResolution"

export class TagForwardResolverAdapter implements ITagForwardResolver {
  constructor(
    // Retained for the frozen XmtpInboxReceiverDriverMount construction; both
    // are unused after the Registry cutover and are removed together with the
    // mount's TagService wiring when the XMTP construction is cut over.
    _contactStorage: ContactStorage,
    _tagService: TagService,
    private readonly resolveTag: (
      tag: string,
    ) => Promise<RegistryTagResolution> = resolveTagViaRegistry,
  ) {}

  async resolveL2(tag: string): Promise<{ l2Address: string } | null> {
    let resolution: RegistryTagResolution
    try {
      resolution = await this.resolveTag(tag)
    } catch (cause) {
      // An invalid claimed tag is a permanent reject, not retryable. Any other
      // throw is a transport/RPC failure — rethrow so the receiver defers and
      // retries on the next poll.
      if (cause instanceof TagValidationError) return null
      throw cause
    }
    return resolution.status === "resolved" ? { l2Address: resolution.l2Address } : null
  }
}

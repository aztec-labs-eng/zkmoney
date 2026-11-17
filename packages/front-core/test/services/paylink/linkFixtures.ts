import { Fr } from "@aztec-labs/aztec.js/fields"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import { encodePaylinkInline } from "@obsidion/sdk"
import type { LinkReadKey, LinkReadStash } from "../../../src/core/services/paylink/linkStatus"
import type { LinkPageFacts } from "../../../src/core/services/paylink/linkView"

/** A page on rollup 1 of chain 31337, with email-locked links off. */
export const FACTS: LinkPageFacts = {
  network: Network.SANDBOX,
  l1ChainId: 31337,
  profileRollupVersion: "1",
  emailLockedLinks: false,
}

/** A link's fragment, by default a direct link made on the page's rollup. */
export function fragmentOf(
  opts: { secret?: bigint; rollupVersion?: number; email?: boolean } = {},
): string {
  return encodePaylinkInline({
    secret: new Fr(opts.secret ?? 7n),
    paylinkType: opts.email ? DEFAULT_CONTRACTS.paylinkEmail : DEFAULT_CONTRACTS.paylinkDirect,
    classId: new Fr(2n),
    chainId: FACTS.l1ChainId,
    fallbackKeyHash: new Fr(3n),
    rollupVersion: opts.rollupVersion ?? Number(FACTS.profileRollupVersion),
    escrowTagSecret: Grumpkin.generator,
  })
}

/** A stash in memory, its kept values open to the test. */
export function memoryStash(): LinkReadStash & { kept: Map<LinkReadKey, string> } {
  const kept = new Map<LinkReadKey, string>()
  return {
    kept,
    get: (key) => kept.get(key) ?? null,
    set: (key, value) => void kept.set(key, value),
    remove: (key) => void kept.delete(key),
  }
}

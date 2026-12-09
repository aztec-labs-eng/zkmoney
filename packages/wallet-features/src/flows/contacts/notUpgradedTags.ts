import { bestEffort } from "@obsidion/core/errors"
import {
  accountContacts,
  type QueryEntry,
  type RegistryTagResolution,
  type Session,
} from "@obsidion/front-core/headless"

/**
 * The tags among `tags` still on a retired rollup, each read afresh. A contact carried over from one
 * keeps its old address until its tag resolves here; then the book takes the new one.
 */
export async function notUpgradedTags(
  session: Pick<Session, "contacts"> & {
    page: { chain: { tagResolution(tag: string): QueryEntry<RegistryTagResolution> } }
  },
  tags: readonly string[],
): Promise<string[]> {
  const found = await Promise.all(
    tags.map(async (tag) => {
      // Each list visit reads again. A failed read gives undefined.
      const resolution = await bestEffort(
        "contact.unavailable",
        session.page.chain.tagResolution(tag).read(),
      )
      if (resolution?.status === "resolved") {
        await bestEffort(
          "unknown",
          accountContacts(session).updateL2Address(tag, resolution.l2Address),
        )
      }
      return resolution?.status === "staleRollup" ? tag : undefined
    }),
  )
  return found.filter((tag) => tag !== undefined)
}

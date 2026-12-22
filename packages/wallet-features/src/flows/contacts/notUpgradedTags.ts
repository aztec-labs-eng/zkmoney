import { bestEffort } from "@obsidion/core/errors"
import {
  accountContacts,
  type QueryEntry,
  type RegistryTagResolution,
  type Session,
} from "@obsidion/front-core/headless"

type HealSession = Pick<Session, "contacts" | "transfers" | "db">

export async function notUpgradedTags(
  session: HealSession & {
    page: { chain: { tagResolution(tag: string): QueryEntry<RegistryTagResolution> } }
  },
  tags: readonly string[],
): Promise<string[]> {
  const found = await Promise.all(
    tags.map(async (tag) => {
      const resolution = await bestEffort(
        "contact.unavailable",
        session.page.chain.tagResolution(tag).read(),
      )
      if (resolution?.status === "resolved") {
        await bestEffort("unknown", repoint(session, tag, resolution.l2Address))
      }
      return resolution?.status === "staleRollup" ? tag : undefined
    }),
  )
  return found.filter((tag) => tag !== undefined)
}

async function repoint(session: HealSession, tag: string, l2Address: string): Promise<void> {
  const contacts = accountContacts(session)
  const { transfers, db } = session
  await Promise.all([contacts.ready, transfers.ready])
  await db.write(async (w) => {
    const dropped = await contacts.updateL2Address(tag, l2Address, w)
    for (const address of dropped) await transfers.untag(tag, address, w)
  })
}

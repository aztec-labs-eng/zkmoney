/**
 * `ContactsByL2` over the mobile ContactStorage: display lookup by L2 address plus best-effort
 * auto-add of a registry-verified first-time sender.
 */

import type { ContactsByL2 } from "@obsidion/front-core"

type ContactEntry = {
  tag?: string
  address: string
  addressKind?: string
}

export interface ContactStorageLike {
  getEntries(): Promise<ContactEntry[]>
  addEntry(entry: {
    name: string
    address: string
    addressKind: "aztec-l2"
    tag: string
    verified: boolean
  }): Promise<unknown>
}

export function createContactsByL2FromStorage(contactStorage: ContactStorageLike): ContactsByL2 {
  return {
    findByL2Address: async (addr) => {
      try {
        const needle = addr.toLowerCase()
        const match = (await contactStorage.getEntries()).find(
          (e) =>
            e.tag &&
            (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
            e.address.toLowerCase() === needle,
        )
        return match?.tag ? { tag: match.tag } : null
      } catch {
        return null
      }
    },
    registerL2: async ({ tag, l2Address }) => {
      try {
        await contactStorage.addEntry({
          name: tag,
          address: l2Address,
          addressKind: "aztec-l2",
          tag,
          verified: true,
        })
      } catch {
        // duplicate etc, no op
      }
    },
  }
}

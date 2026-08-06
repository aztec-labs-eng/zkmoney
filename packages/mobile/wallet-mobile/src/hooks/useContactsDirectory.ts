import { useCallback, useMemo } from "react"
import {
  useContactsDirectory as useContactsDirectoryCore,
  type ContactRow,
} from "@obsidion/front-core"
import { useFocusEffect } from "expo-router"

export { isPaymentContactEntry, contactRowFromEntry, type ContactRow } from "@obsidion/front-core"

export function contactsToNativeJson(contacts: ContactRow[]): string {
  return JSON.stringify(
    contacts.map((c) => ({
      id: c.id,
      name: c.name,
      tag: c.addressKind === "ethereum-l1" ? c.tag : `@${c.tag}.zk.money`,
      address: c.address,
      addressKind: c.addressKind,
      provider: c.provider,
      provenance: c.provenance,
    })),
  )
}

/**
 * Mobile wrapper over front-core's contacts directory: adds tab-focus-driven refresh and the `contactsJson`
 * derivation in the `@${tag}.zk.money` shape the SwiftUI bridge expects.
 */
export function useContactsDirectory() {
  const directory = useContactsDirectoryCore()
  const { refresh } = directory

  useFocusEffect(
    useCallback(() => {
      refresh().catch(console.warn)
    }, [refresh]),
  )

  const contactsJson = useMemo(() => contactsToNativeJson(directory.contacts), [directory.contacts])

  return { ...directory, contactsJson }
}

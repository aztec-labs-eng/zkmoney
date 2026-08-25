import { useEffect, useRef } from "react"
import {
  ContactStorage,
  useInlineAddContact,
  type ContactRow,
  type InlineAddedContact,
} from "@obsidion/front-core"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { resolveTagForCommit, resolveTagViaRegistry } from "./registryResolution"
import { freshResolutionConfirms, inlinePanelState, shouldResolveInline } from "./contactsView"

/** Write-through for the shared add-contact hooks over ContactStorage. */
export async function addContact(
  name: string,
  address: string,
  email?: string,
  verified?: boolean,
  tag?: string,
): Promise<{ success: boolean; errors?: string }> {
  try {
    await ContactStorage.get().addEntry({ name, address, email, verified, tag })
    return { success: true }
  } catch (e) {
    return { success: false, errors: e instanceof Error ? e.message : String(e) }
  }
}

export const getContacts = () => ContactStorage.get().getEntries()

/**
 * Registry type-ahead behind any contact search field: debounced resolution of a typed @tag with no
 * local match, plus a save that persists only an address a fresh-manifest resolution confirms.
 */
export function useInlineContactSearch(
  contacts: ContactRow[],
  query: string,
  refreshContacts: () => Promise<void>,
) {
  const ownTag = loadWalletIdentity()?.handle
  const inline = useInlineAddContact({
    addContact,
    getContacts,
    refreshContacts,
    resolveTag: resolveTagViaRegistry,
    ownTag,
  })

  // The ref dedups re-fires caused by contacts-array refreshes so a registry lookup runs once per tag.
  const lastResolveRequested = useRef<string | null>(null)
  useEffect(() => {
    if (!shouldResolveInline(contacts, query)) {
      lastResolveRequested.current = null
      inline.resolveTag("")
      return
    }
    if (lastResolveRequested.current === query) return
    const timer = setTimeout(() => {
      lastResolveRequested.current = query
      void inline.resolveTag(query)
    }, 300)
    return () => clearTimeout(timer)
  }, [query, contacts, inline.resolveTag])

  // The hook's own lock only covers the write; this one covers the commit-resolution fetch in front
  // of it, where `isSaving` is still false and the CTA still enabled.
  const savingRef = useRef(false)
  const save = async (tag: string): Promise<InlineAddedContact | null> => {
    if (savingRef.current) return null
    savingRef.current = true
    try {
      let fresh
      try {
        fresh = await resolveTagForCommit(tag)
      } catch {
        return null
      }
      if (!freshResolutionConfirms(inline.lastResolved, tag, fresh)) {
        await inline.resolveTag(tag)
        return null
      }
      return await inline.saveResolvedTag(tag)
    } finally {
      savingRef.current = false
    }
  }

  return {
    panel: inlinePanelState(contacts, query, inline.lastResolved),
    isSaving: inline.isSaving,
    saveError: inline.saveError,
    save,
  }
}

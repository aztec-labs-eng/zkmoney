import { useCallback, useRef, useState } from "react"
import { normalizeTag, type Contact } from "@obsidion/front-core"
import { resolveTagViaRegistry } from "../platform/oxide/registryTagResolution"

interface AddContactResponse {
  success: boolean
  errors?: string
}

interface UseInlineAddContactArgs {
  addContact: (
    name: string,
    address: string,
    email?: string,
    verified?: boolean,
    tag?: string,
  ) => Promise<AddContactResponse>
  getContacts: () => Promise<Contact[]>
  refreshContacts: () => Promise<void>
}

export type InlineResolveStatus = "resolving" | "found" | "not_found"

export interface InlineResolveResult {
  tag: string
  status: InlineResolveStatus
  /** Set only when `status === "found"`. Cached so the save step doesn't have
   *  to re-resolve. */
  address?: string
}

export interface InlineAddedContact {
  tag: string
  address: string
}

/**
 * Inline counterpart to `useAddContactSheet`. Splits the sheet's combined
 * resolve+save into two phases driven by NewPayment:
 *
 *   • `resolveTag(tag)` — fired by the native side as the user types
 *     (debounced). Sets `lastResolved` so the noMatchesState panel can
 *     render "Looking up…", "Add @<tag>", or "No user found for @<tag>".
 *     Stale responses are ignored — only the most recent `resolveTag` call
 *     can win.
 *
 *   • `saveResolvedTag(tag)` — fired on the Add-CTA tap. Uses the cached
 *     address from `lastResolved` to skip a second RPC, writes through
 *     `addContact`, refreshes the directory, and returns
 *     `{tag, address}` so the caller can open the new contact's chat.
 */
export function useInlineAddContact({
  addContact,
  getContacts,
  refreshContacts,
}: UseInlineAddContactArgs) {
  const [lastResolved, setLastResolved] = useState<InlineResolveResult | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState("")

  // Tag of the most-recent `resolveTag` call. Used to discard stale RPC
  // responses when the user keeps typing.
  const currentResolveTagRef = useRef<string | null>(null)

  const resolveTag = useCallback(
    async (rawTag: string) => {
      const tag = normalizeTag(rawTag)
      if (!tag) {
        currentResolveTagRef.current = null
        setLastResolved(null)
        return
      }

      currentResolveTagRef.current = tag
      setLastResolved({ tag, status: "resolving" })

      try {
        const result = await resolveTagViaRegistry(tag)
        if (currentResolveTagRef.current !== tag) return // stale
        if (result.status !== "resolved") {
          // notFound + staleRollup both collapse to "not_found" — the inline
          // panel has no distinct stale-rollup surface (that copy lives on the
          // full add-contact sheet).
          setLastResolved({ tag, status: "not_found" })
          return
        }
        setLastResolved({ tag, status: "found", address: result.l2Address })
      } catch {
        if (currentResolveTagRef.current !== tag) return
        setLastResolved({ tag, status: "not_found" })
      }
    },
    [],
  )

  const saveResolvedTag = useCallback(
    async (rawTag: string): Promise<InlineAddedContact | null> => {
      const tag = normalizeTag(rawTag)
      if (!tag) return null

      const cached = lastResolved
      const address =
        cached && cached.tag === tag && cached.status === "found" ? cached.address : undefined
      if (!address) {
        setSaveError("Tag not resolved yet")
        return null
      }

      setIsSaving(true)
      setSaveError("")
      try {
        const entries = await getContacts()
        if (entries.some((e) => e.tag === tag)) {
          setSaveError(`@${tag}.zk.money is already in your contacts`)
          return null
        }

        const response = await addContact(tag, address, undefined, undefined, tag)
        if (!response.success) {
          setSaveError(response.errors ?? "Could not add contact")
          return null
        }

        await refreshContacts()
        return { tag, address }
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : "Could not add contact")
        return null
      } finally {
        setIsSaving(false)
      }
    },
    [addContact, getContacts, lastResolved, refreshContacts],
  )

  return { lastResolved, isSaving, saveError, resolveTag, saveResolvedTag }
}

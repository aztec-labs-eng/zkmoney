import { useState } from "react"
import {
  normalizeTag,
  type ContactRow,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import { useLookup, useStore } from "@obsidion/front-core/react"
import type { ContactSession, TagResolutionPage } from "./contactPay"
import type { ContactSearchFlow } from "./contactSearchFlow"
import {
  contactSaveError,
  inlinePanelState,
  inlineResolution,
  reservedAnswer,
  shouldResolveInline,
} from "../../contacts/contactsView"

/** How long a typed @tag holds before the Registry reads it. */
const RESOLVE_DELAY_MS = 300

/**
 * Registry type-ahead behind any contact search field: the Registry's answer for a typed @tag with
 * no local match, the claim server's for a miss, and `search`'s save of what it found.
 */
export function useInlineContactSearch(
  session: Pick<ContactSession, "identity"> & TagResolutionPage,
  search: ContactSearchFlow,
  contacts: ContactRow[],
  query: string,
) {
  const ownTag = useStore(session.identity, (s) => s.value?.handle)
  const tag = shouldResolveInline(contacts, query, ownTag) ? normalizeTag(query) : null
  const read = useLookup(tag ?? undefined, session.page.chain.tagResolution, {
    delayMs: RESOLVE_DELAY_MS,
  })
  // The last answer stays while the tag it answers, typed back, is read again. A field that mounts
  // on a tag already read, as Send under the sheet a pick opens, starts on its cached answer.
  const [last, setLast] = useState<{ tag: string; value: RegistryTagResolution } | undefined>(
    () => {
      const cached = tag ? session.page.chain.tagResolution(tag).get() : undefined
      return tag && cached?.status === "ready" ? { tag, value: cached.value } : undefined
    },
  )
  if (!tag && last) setLast(undefined)
  if (tag && read.status === "answered" && (last?.tag !== tag || last.value !== read.value))
    setLast({ tag, value: read.value })
  const resolved = inlineResolution(tag, read, last)

  const missed = inlinePanelState(contacts, query, resolved, ownTag)
  const reserve = useLookup(
    missed.kind === "no-user-found" ? missed.tag : undefined,
    search.probe,
    {
      delayMs: 0,
    },
  )
  const progress = useStore(search.state)

  return {
    panel: inlinePanelState(contacts, query, resolved, ownTag, reservedAnswer(reserve)),
    isSaving: progress.saving,
    saveError: contactSaveError(progress, query),
    cancel: search.cancel,
    save: async (found: string) => {
      const saved = await search.save(found, resolved)
      if (saved !== "changed") return saved
      // The Registry moved on: read the tag again, showing "Looking up" as it does.
      setLast(undefined)
      read.retry()
      return null
    },
  }
}

import { useSyncExternalStore } from "react"
import { useStore } from "@obsidion/front-core"
import { enteredIdentity } from "../../session/account"
import { useSession } from "../../session/session"
import { drawnOfferTag, subscribeDrawnOffer } from "../registration/nameGrant"
import { tabStash } from "../../platform/storage/tabStash"

/** Whether the drawn tag is still a draft: it stays hidden until the passkey is made. */
export function useTagUnpicked(): boolean {
  const draft = useSyncExternalStore(subscribeDrawnOffer, drawnOfferTag)
  const { identity, device } = useSession()
  const entered = enteredIdentity(useStore(identity), useStore(device).passkeyMap)
  return draft !== undefined && entered === null
}

// The own tag typed so far, kept for the tab so the pick survives a detour through verification.
const DRAFT_KEY = "obsidion.tag-draft"

export function loadTagDraft(): string {
  try {
    return tabStash.get(DRAFT_KEY) ?? ""
  } catch {
    return ""
  }
}

export function saveTagDraft(typed: string): void {
  try {
    if (typed) tabStash.set(DRAFT_KEY, typed)
    else tabStash.remove(DRAFT_KEY)
  } catch {
    // Unsaved: the sheet opens empty next time.
  }
}

/** The tag settled on before the passkey: a kept draw, a paid pick, or a past user's free one. */
export interface ChosenTag {
  tag: string
  route: "random" | "paid" | "past_user"
}

// Kept for the tab, so a reload at the passkey step resumes the same tag at the same price.
const CHOSEN_KEY = "obsidion.tag-chosen"

export function loadChosenTag(): ChosenTag | undefined {
  try {
    const saved = tabStash.get(CHOSEN_KEY)
    return saved ? (JSON.parse(saved) as ChosenTag) : undefined
  } catch {
    return undefined
  }
}

export function saveChosenTag(chosen: ChosenTag | undefined): void {
  try {
    if (chosen) tabStash.set(CHOSEN_KEY, JSON.stringify(chosen))
    else tabStash.remove(CHOSEN_KEY)
  } catch {
    // Unsaved: a reload asks for the tag again.
  }
}

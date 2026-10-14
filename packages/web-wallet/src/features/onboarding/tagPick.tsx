import { useSyncExternalStore } from "react"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { drawnOfferTag, subscribeDrawnOffer } from "./nameGrant"
import { openRegistration, useRegistrationTagChangeable } from "./openRegistration"
import { registrationRouteFor } from "./registrationFunnel"

// The tag picker opens from Home's step; Home owns the modal.
let picking = false
const pickListeners = new Set<() => void>()
export function setPicking(open: boolean): void {
  picking = open
  pickListeners.forEach((listener) => listener())
}
export function usePicking(): boolean {
  return useSyncExternalStore(
    (listener) => {
      pickListeners.add(listener)
      return () => pickListeners.delete(listener)
    },
    () => picking,
  )
}

/** Whether the tag is still to pick: the drawn tag stays hidden until then. */
export function useTagUnpicked(): boolean {
  const draft = useSyncExternalStore(subscribeDrawnOffer, drawnOfferTag)
  const changeable = useRegistrationTagChangeable()
  const tag = openRegistration()?.record.tag
  // An own tag is picked though still changeable: it waits on activation, open to the past-user claim.
  const own = tag !== undefined && ["paid", "past_user"].includes(registrationRouteFor(tag) ?? "")
  return (changeable && !own) || (draft !== undefined && !loadOnboardedIdentity())
}

// The own tag typed so far, kept for the tab so the pick survives a detour through verification.
const DRAFT_KEY = "obsidion.tag-draft"

export function loadTagDraft(): string {
  try {
    return sessionStorage.getItem(DRAFT_KEY) ?? ""
  } catch {
    return ""
  }
}

export function saveTagDraft(typed: string): void {
  try {
    if (typed) sessionStorage.setItem(DRAFT_KEY, typed)
    else sessionStorage.removeItem(DRAFT_KEY)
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
    const saved = sessionStorage.getItem(CHOSEN_KEY)
    return saved ? (JSON.parse(saved) as ChosenTag) : undefined
  } catch {
    return undefined
  }
}

export function saveChosenTag(chosen: ChosenTag | undefined): void {
  try {
    if (chosen) sessionStorage.setItem(CHOSEN_KEY, JSON.stringify(chosen))
    else sessionStorage.removeItem(CHOSEN_KEY)
  } catch {
    // Unsaved: a reload asks for the tag again.
  }
}

import { useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { drawnOfferTag, subscribeDrawnOffer } from "./nameGrant"
import { openRegistration, useRegistrationTagChangeable } from "./openRegistration"
import { registrationRouteFor } from "./registrationFunnel"

// The tag picker opens from Home's step and from the top bar's chip; Home owns the modal.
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

/** The top bar's stand-in for the account button while the tag is unpicked. */
export function PickTagChip() {
  const navigate = useNavigate()
  return (
    <button
      type="button"
      className="zkm-btn-reset ww-account ww-account--pick"
      data-testid="pick-tag-chip"
      onClick={() => {
        navigate("/")
        setPicking(true)
      }}
    >
      <span className="ww-account__pick-icon" aria-hidden>
        ?
      </span>
      <span className="ww-account__pick">
        <b>Pick your tag</b>
      </span>
    </button>
  )
}

// A random tag kept at signup is revealed once, on the first Home after its passkey.
const WELCOME_KEY = "obsidion.tag-welcome"

export function rememberTagWelcome(tag: string): void {
  try {
    sessionStorage.setItem(WELCOME_KEY, tag)
  } catch {
    // Unsaved: Home opens on the deposit step without the reveal.
  }
}

export function tagWelcomeFor(tag: string): boolean {
  try {
    return sessionStorage.getItem(WELCOME_KEY) === tag
  } catch {
    return false
  }
}

export function clearTagWelcome(): void {
  try {
    sessionStorage.removeItem(WELCOME_KEY)
  } catch {
    // Nothing to clear.
  }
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

import { useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { drawnOfferTag, subscribeDrawnOffer } from "./nameGrant"
import { useRegistrationTagChangeable } from "./openRegistration"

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
  return changeable || (draft !== undefined && !loadOnboardedIdentity())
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
        <span>Free · 10 seconds</span>
      </span>
    </button>
  )
}

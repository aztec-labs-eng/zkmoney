import { useCallback, useSyncExternalStore } from "react"
import { createExternalState } from "../lib/externalState"

const HIDE_BALANCES_KEY = "webwallet.hide-balances"

const hideBalances = createExternalState(localStorage.getItem(HIDE_BALANCES_KEY) === "true")

function saveHideBalances(hidden: boolean): void {
  localStorage.setItem(HIDE_BALANCES_KEY, String(hidden))
  hideBalances.set(hidden)
}

/** Hide-balances preference, shared live between Home and Settings. */
export function useHideBalances(): [boolean, (hidden: boolean) => void] {
  const hidden = useSyncExternalStore(hideBalances.subscribe, hideBalances.get)
  return [hidden, saveHideBalances]
}

const INVITE_DISMISSED_KEY = "webwallet.invite-card-dismissed"

const inviteDismissed = createExternalState(localStorage.getItem(INVITE_DISMISSED_KEY) === "true")

/** "Invite friends" rail card dismissal — permanent per device. */
export function useInviteCardDismissed(): [boolean, () => void] {
  const dismissed = useSyncExternalStore(inviteDismissed.subscribe, inviteDismissed.get)
  const dismiss = useCallback(() => {
    localStorage.setItem(INVITE_DISMISSED_KEY, "true")
    inviteDismissed.set(true)
  }, [])
  return [dismissed, dismiss]
}

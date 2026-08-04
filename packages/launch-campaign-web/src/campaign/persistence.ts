const NOTIFICATIONS_PROMPT_KEY = "zkm.campaign.notificationsPromptSeen"

/**
 * Whether the user has already been shown the notifications prompt.
 *
 * INTEGRATION: this belongs on the user record server-side. Held in localStorage only because
 * there is no backend yet, which means the prompt reappears on a new device or after a cache
 * clear — the one behavior ULT-562 explicitly rules out.
 */
export function hasSeenNotificationsPrompt(): boolean {
  try {
    return window.localStorage.getItem(NOTIFICATIONS_PROMPT_KEY) === "1"
  } catch {
    return false
  }
}

export function markNotificationsPromptSeen(): void {
  try {
    window.localStorage.setItem(NOTIFICATIONS_PROMPT_KEY, "1")
  } catch {
    // Private browsing or a full quota. Losing the flag only re-shows the prompt.
  }
}

export function clearNotificationsPromptSeen(): void {
  try {
    window.localStorage.removeItem(NOTIFICATIONS_PROMPT_KEY)
  } catch {
    // As above.
  }
}

/**
 * Content script in Gmail's OWN world, whose whole job is one string.
 *
 * `GLOBALS` is page JavaScript, and a content script in the isolated world cannot read page
 * variables. This runs beside Gmail's own code, reads the inbox key and parks it on an attribute
 * the isolated script can see. It reads nothing else and sends nothing anywhere.
 */

import { INBOX_KEY_ATTRIBUTE, inboxKeyFromGlobals } from "./session"

function publish(): void {
  const key = inboxKeyFromGlobals((window as { GLOBALS?: unknown }).GLOBALS)
  if (key !== null) document.documentElement.setAttribute(INBOX_KEY_ATTRIBUTE, key)
}

publish()
// Gmail rewrites its page state on an account switch, and the key changes with it.
document.addEventListener("visibilitychange", publish)

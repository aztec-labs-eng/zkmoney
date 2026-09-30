import { readWalletPresence } from "@obsidion/passkey-web"

/** Whether this browser's wallet already holds `handle`: its presence cookie names it. */
export function walletHoldsTag(handle: string): boolean {
  return (
    readWalletPresence(document.cookie, location.protocol === "https:") === handle.toLowerCase()
  )
}

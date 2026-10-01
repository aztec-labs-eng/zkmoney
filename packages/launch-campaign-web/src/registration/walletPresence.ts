import { readWalletPresence } from "@obsidion/passkey-web"

/** Whether this browser's wallet holds an account or a registration under way. */
export function walletStartedHere(): boolean {
  return readWalletPresence(document.cookie, location.protocol === "https:")
}

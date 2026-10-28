/**
 * This account's pot-signing pubkey (wire form): what a pot roster commits to for it. Derived from
 * the master secret, so it is the same on every device. A leaf, so the handshake screens can read
 * it without the request stack.
 */
import { derivePotSigningPubkey, encodePotPubkey } from "@obsidion/sdk"
import { getAuthService } from "../../platform/auth/useAuthenticator"

export async function ownPotSigningPubkey(): Promise<string> {
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked. Unlock to join")
  return encodePotPubkey(await derivePotSigningPubkey(masterSecret))
}

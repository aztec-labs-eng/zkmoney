import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { clearWalletIdentity, loadWalletIdentity } from "../identity/walletIdentity"

/** Account stores load once per page. A switched session must reload before registration resumes. */
export function reloadTicketSignupSession(
  previousStorageId: string | null,
  l2Address: string,
): boolean {
  const identity = loadWalletIdentity()
  if (identity && identity.address.toLowerCase() !== l2Address.toLowerCase()) clearWalletIdentity()
  if (
    getAuthService()?.recordsStale?.() ||
    (previousStorageId !== null && previousStorageId !== getActiveStorageId())
  ) {
    window.location.reload()
    return true
  }
  return false
}

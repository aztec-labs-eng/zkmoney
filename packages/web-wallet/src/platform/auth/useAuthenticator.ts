import {
  AccountStorage,
  compAddrToAztecAddrStr,
  useAztecContext,
  type UseAuthenticator,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { webStorage } from "../storage/WebStorageAdapter"
import { WebAlphaAuthService, type StoredAccountSnapshot } from "./WebAlphaAuthService"

let singleton: WebAlphaAuthService | undefined

/** Process-wide auth-service singleton (mirrors mobile's `MobileAlphaAuthService.get()`). */
export function getAuthService(): WebAlphaAuthService {
  if (!singleton) {
    const config = getConfig()
    singleton = new WebAlphaAuthService({
      storage: webStorage,
      rpId: config.rpId,
      rpName: config.rpName,
      // The e2e build drives Chromium's virtual authenticators, which the hybrid hint can steer
      // the sheet away from; nothing else sets this.
      laptopHints: import.meta.env.VITE_E2E_SUPPRESS_PASSKEY_HINTS === "true" ? null : undefined,
    })
  }
  return singleton
}

/** The singleton if one was built; a sign-out before any boot has nothing to clear. */
export function peekAuthService(): WebAlphaAuthService | undefined {
  return singleton
}

/** The stored account as a cache restore compares it. */
async function readStoredAccount(): Promise<StoredAccountSnapshot | null> {
  const account = await AccountStorage.get().getAccount()
  if (!account) return null
  const passkey =
    account.signKeyConfig.type === AUTH_TYPE.WEB_AUTHN ? account.signKeyConfig.webauthnData : null
  if (!passkey) return { kind: "other" }
  return {
    kind: "webauthn",
    credentialId: passkey.credentialId,
    pubkey: passkey.pubkey,
    address: await compAddrToAztecAddrStr(account.completeAddress),
  }
}

/**
 * `UseAuthenticator` for front-core's `AccountProvider`/`useAccount`. Web has
 * no biometric unlock modal — a locked MSK surfaces through `useAccount`'s
 * `unlockError`/`retryUnlock` flow instead (recover → verify → commit). The
 * wallet's address derivation and the stored account are handed to the service
 * in the same render front-core's account effect depends on, so a cached key
 * can be proved before that effect asks for it.
 */
export const useAuthenticator: UseAuthenticator = () => {
  const { obsidionWallet } = useAztecContext()
  const service = getAuthService()
  if (obsidionWallet) {
    service.setAddressDeriver(async (msk) =>
      (await obsidionWallet.deriveAccountAddress(msk)).toString(),
    )
    service.setAccountReader(readStoredAccount)
  }
  return { showUnlockModal: false, authService: service }
}

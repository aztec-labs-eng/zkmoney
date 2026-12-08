import * as actual from "@zkmoney/wallet-features/flows/identity/passkeyAccount"
import { WalletError } from "@zkmoney/core/errors"
import { fixtureState, pause } from "./control"
export * from "@zkmoney/wallet-features/flows/identity/passkeyAccount"

export const reusePasskeyAccount: typeof actual.reusePasskeyAccount = async (...args) => {
  if (!fixtureState()) return actual.reusePasskeyAccount(...args)
  await pause(1500)
  const state = new URLSearchParams(location.search).get("registrationFixture")
  if (state === "passkey-mismatch") throw new WalletError("passkey.claimMismatch")
  throw new DOMException("Capture passkey is unavailable", "NotAllowedError")
}

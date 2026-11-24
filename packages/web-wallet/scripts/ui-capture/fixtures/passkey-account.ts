import * as actual from "@obsidion/wallet-features/engine/identity/passkeyAccount"
import { PasskeyMismatchError } from "../../../src/features/identity/passkeyMismatch"
import { fixtureState, pause } from "./control"
export * from "@obsidion/wallet-features/engine/identity/passkeyAccount"

export const reusePasskeyAccount: typeof actual.reusePasskeyAccount = async (...args) => {
  if (!fixtureState()) return actual.reusePasskeyAccount(...args)
  await pause(1500)
  const state = new URLSearchParams(location.search).get("registrationFixture")
  if (state === "passkey-mismatch") throw new PasskeyMismatchError()
  throw new DOMException("Capture passkey is unavailable", "NotAllowedError")
}

import { useStore } from "@obsidion/front-core/react"
import * as actual from "@obsidion/wallet-features/flows/backupPasskey/useAccountKeys"
import { backupFixture } from "./backup-passkey"
export * from "@obsidion/wallet-features/flows/backupPasskey/useAccountKeys"

export const useAccountKeys: typeof actual.useAccountKeys = (session) => {
  const real = actual.useAccountKeys(session)
  const address = useStore(session.identity, (s) => s.value?.address)
  return backupFixture() && address ? session.accountKeys(address) : real
}

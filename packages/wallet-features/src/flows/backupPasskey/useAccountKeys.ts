import { serviceStatus, type QueryEntry, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { AccountKeys } from "./accountKeys"

type KeysSession = Pick<Session, "contractService" | "wallet" | "identity" | "accountKeys">

/** The session account's key read, once the wallet and the contract service are built. */
export function useAccountKeys(
  session: KeysSession,
): QueryEntry<AccountKeys | "unverified"> | undefined {
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const address = useStore(session.identity, (s) => s.value?.address)
  return contracts && walletBuilt && address ? session.accountKeys(address) : undefined
}

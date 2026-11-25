import { serviceStatus, type QueryEntry } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { AccountKeys } from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
import { useSession } from "../../session/session"

/** The session account's key read, once the wallet and the contract service are built. */
export function useAccountKeys(): QueryEntry<AccountKeys | "unverified"> | undefined {
  const session = useSession()
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const address = useStore(session.identity, (s) => s.value?.address)
  return contracts && walletBuilt && address ? session.accountKeys(address) : undefined
}

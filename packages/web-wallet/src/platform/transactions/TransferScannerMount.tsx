/**
 * TransferScannerMount — side-effect-only component (inside WalletGate) running the chain-native
 * incoming-transfer ingest. Independent of XMTP and of the leader lock: every unlocked tab may
 * scan — the store's txHash idempotency dedupes. Pauses while the tab is hidden; ticks on
 * visibility return.
 */

import { useEffect } from "react"
import {
  ContactStorage,
  TransactionStorage,
  TransferEventScanner,
  createTagForwardResolver,
  createTransferEventSource,
  getActiveNetworkId,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"
import { resolveTagForCommit } from "../../features/contacts/registryResolution"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { webStorage } from "../storage/WebStorageAdapter"
import { createContactsByL2 } from "../xmtp/adapters"

export function TransferScannerMount(): null {
  const { tokenService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()

  useEffect(() => {
    const identity = loadWalletIdentity()
    const networkId = getActiveNetworkId()
    if (!tokenService || !obsidionWallet || !identity || !networkId) return

    let disposed = false
    let scanner: TransferEventScanner | undefined
    let startIfVisible = () => {}
    const onVisibility = () => startIfVisible()

    void tokenService
      .fetchTokenInformation()
      .then((token) => {
        if (disposed) return
        scanner = new TransferEventScanner({
          source: createTransferEventSource({
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress: identity.address,
          }),
          storage: webStorage,
          transactionStore: TransactionStorage.get(webStorage),
          // Always the Registry with a fresh manifest — the contact cache never vouches for a sender.
          tags: createTagForwardResolver(resolveTagForCommit),
          contacts: createContactsByL2(ContactStorage.get()),
          token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
        })
        startIfVisible = () => {
          if (document.visibilityState === "visible") {
            void scanner!.start({
              accountAddress: identity.address,
              accountTag: identity.handle,
              networkId,
            })
          } else {
            scanner!.stop()
          }
        }
        startIfVisible()
        document.addEventListener("visibilitychange", onVisibility)
      })
      .catch((err) => console.warn("[TransferScannerMount] token info unavailable", err))

    return () => {
      disposed = true
      document.removeEventListener("visibilitychange", onVisibility)
      scanner?.stop()
    }
  }, [tokenService, obsidionWallet])

  return null
}

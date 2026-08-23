/**
 * TransferScannerMount — side-effect-only component (inside WalletGate) running the chain-native
 * incoming-transfer ingest. Independent of XMTP. Exactly one tab scans at a time: the visible tab
 * holds the `transfer-scan` Web Lock while scanning, so two tabs can never interleave
 * TransactionStorage's read-modify-write or advance the shared cursor past each other's rows
 * (browsers without Web Locks fall back to scanning per-tab). Pauses while the tab is hidden;
 * re-acquires on visibility return.
 *
 * Also owns the request-fulfilment reconciler: receive rows are inserted here, and the reconciler
 * listens to that in-process insert event (plus a store sweep for the receive-before-request
 * order), so it must live with the scanner rather than the XMTP pipeline — it then also runs in
 * XMTP-unsupported browsers and non-leader tabs.
 */

import { useEffect } from "react"
import {
  ContactStorage,
  RequestStorage,
  TransactionStorage,
  TransferEventScanner,
  createTagForwardResolver,
  createTransferEventSource,
  getActiveNetworkId,
  startRequestFulfillmentReconciler,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"
import { resolveTagForCommit } from "../../features/contacts/registryResolution"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { webStorage } from "../storage/WebStorageAdapter"
import { createContactsByL2 } from "../xmtp/adapters"

const TRANSFER_SCAN_LOCK = "transfer-scan"

export function TransferScannerMount(): null {
  const { tokenService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()

  useEffect(() => {
    const identity = loadWalletIdentity()
    const networkId = getActiveNetworkId()
    if (!tokenService || !obsidionWallet || !identity || !networkId) return

    const transactionStore = TransactionStorage.get(webStorage)
    const stopReconciler = startRequestFulfillmentReconciler(RequestStorage.get(), transactionStore)

    let disposed = false
    let scanner: TransferEventScanner | undefined
    let startIfVisible = () => {}
    let releaseLock = () => {}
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
          transactionStore,
          // Always the Registry with a fresh manifest — the contact cache never vouches for a sender.
          tags: createTagForwardResolver(resolveTagForCommit),
          contacts: createContactsByL2(ContactStorage.get()),
          token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
        })
        const context = {
          accountAddress: identity.address,
          accountTag: identity.handle,
          networkId,
        }

        // Lock leadership: request while visible, withdraw/release while hidden.
        let abort: AbortController | null = null
        let releaseHold: (() => void) | null = null
        const acquire = () => {
          if (abort || disposed) return
          if (typeof navigator.locks?.request !== "function") {
            // No Web Locks: single-tab semantics, scan directly.
            void scanner!.start(context)
            return
          }
          abort = new AbortController()
          const held = new Promise<void>((resolve) => {
            releaseHold = resolve
          })
          navigator.locks
            .request(TRANSFER_SCAN_LOCK, { signal: abort.signal }, async () => {
              await scanner!.start(context)
              await held
              scanner!.stop()
            })
            .catch(() => {}) // withdrawn while waiting (hidden / unmounted)
        }
        const release = () => {
          releaseHold?.()
          releaseHold = null
          abort?.abort()
          abort = null
          scanner?.stop()
        }
        releaseLock = release
        startIfVisible = () => {
          if (disposed) return
          if (document.visibilityState === "visible") acquire()
          else release()
        }
        startIfVisible()
        document.addEventListener("visibilitychange", onVisibility)
      })
      .catch((err) => console.warn("[TransferScannerMount] token info unavailable", err))

    return () => {
      disposed = true
      document.removeEventListener("visibilitychange", onVisibility)
      startIfVisible = () => {}
      releaseLock()
      scanner?.stop()
      stopReconciler()
    }
  }, [tokenService, obsidionWallet])

  return null
}

/**
 * WithdrawScannerMount — side-effect-only component (inside WalletGate) rebuilding withdrawal
 * records from the account's own `Withdraw` events (`WithdrawEventScanner`). Same leadership rule
 * as `TransferScannerMount`: the visible tab holds the `withdraw-scan` Web Lock while scanning, so
 * two tabs never race `WithdrawalStorage` or the shared cursor.
 */

import { useEffect } from "react"
import {
  WithdrawEventScanner,
  createWithdrawEventSource,
  getActiveNetworkId,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"
import {
  currentDeployment,
  ensureWithdrawalTracker,
  getWithdrawalStore,
} from "../../features/withdraw/withdrawGateway"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { getAuthService } from "../auth/useAuthenticator"
import { webStorage } from "../storage/WebStorageAdapter"

const WITHDRAW_SCAN_LOCK = "withdraw-scan"

export function WithdrawScannerMount(): null {
  const { tokenService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()

  useEffect(() => {
    const identity = loadWalletIdentity()
    const networkId = getActiveNetworkId()
    if (!tokenService || !obsidionWallet || !identity || !networkId) return

    let disposed = false
    let building = false
    let built: { acquire: () => void; release: () => void } | undefined

    const build = async (): Promise<void> => {
      if (disposed || built || building) return
      building = true
      try {
        const [token, tracker] = await Promise.all([
          tokenService.fetchTokenInformation(),
          ensureWithdrawalTracker(obsidionWallet),
        ])
        if (disposed) return
        const scanner = new WithdrawEventScanner({
          source: createWithdrawEventSource({
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress: identity.address,
          }),
          storage: webStorage,
          store: getWithdrawalStore(),
          tokenSymbol: token.symbol,
          masterSecret: () => getAuthService().getSecretKey(),
          deployment: currentDeployment,
          onRebuilt: async (record) => {
            await tracker?.watch(record)
          },
        })
        const context = { accountAddress: identity.address, networkId }

        let abort: AbortController | null = null
        let releaseHold: (() => void) | null = null
        const acquire = () => {
          if (abort || disposed) return
          if (typeof navigator.locks?.request !== "function") {
            void scanner.start(context)
            return
          }
          abort = new AbortController()
          const held = new Promise<void>((resolve) => {
            releaseHold = resolve
          })
          navigator.locks
            .request(WITHDRAW_SCAN_LOCK, { signal: abort.signal }, async () => {
              await scanner.start(context)
              await held
              scanner.stop()
            })
            .catch(() => {})
        }
        const release = () => {
          releaseHold?.()
          releaseHold = null
          abort?.abort()
          abort = null
          scanner.stop()
        }
        built = { acquire, release }
        if (!disposed && document.visibilityState === "visible") acquire()
      } catch (err) {
        console.warn("[WithdrawScannerMount] start failed", err)
      } finally {
        building = false
      }
    }

    const onVisibility = () => {
      if (disposed) return
      if (document.visibilityState !== "visible") {
        built?.release()
      } else if (built) {
        built.acquire()
      } else {
        void build()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)

    void build()

    return () => {
      disposed = true
      document.removeEventListener("visibilitychange", onVisibility)
      built?.release()
    }
  }, [tokenService, obsidionWallet])

  return null
}

/**
 * Side-effect-only mount for the chain-native incoming-transfer ingest (`TransferEventScanner`).
 * Lifecycle mirrors `XmtpInboxReceiverDriverMount` (start when context ready, stop on background,
 * tick on active / pull-to-refresh, restart on account/network change). Independent of XMTP.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  ContactStorage,
  TransactionStorage,
  TransferEventScanner,
  createTagForwardResolver,
  createTransferEventSource,
  type ContactsByL2,
  type IStorageAdapter,
  useAccountContext,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"

import { hydrateCurrentWalletIdentity } from "../../profile/currentWalletIdentity"
import { resolveTagViaRegistry } from "../../platform/oxide/registryTagResolution"
import { registerReceiveCatchUp } from "../receiveCatchUp"
import { logger } from "@/utils/logger"

interface Props {
  asyncStorage: IStorageAdapter
}

export function TransferScannerMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()

  const scannerRef = useRef<TransferEventScanner | null>(null)

  useEffect(() => {
    if (!tokenService || !obsidionAccount || !rollupAddress || !obsidionWallet) return

    let cancelled = false
    let appStateSub: { remove: () => void } | null = null
    let unregisterCatchUp: (() => void) | null = null

    const accountAddress = obsidionAccount.getAddress()?.toString()
    if (!accountAddress) return

    void (async () => {
      try {
        const [token, identity] = await Promise.all([
          tokenService.fetchTokenInformation(),
          hydrateCurrentWalletIdentity({ l2Address: accountAddress }),
        ])
        if (cancelled || !identity.tag) return

        const contactStorage = ContactStorage.get(asyncStorage)
        const contacts: ContactsByL2 = {
          findByL2Address: async (addr) => {
            try {
              const needle = addr.toLowerCase()
              const match = (await contactStorage.getEntries()).find(
                (e) =>
                  e.tag &&
                  (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
                  e.address.toLowerCase() === needle,
              )
              return match?.tag ? { tag: match.tag } : null
            } catch {
              return null
            }
          },
          registerL2: async ({ tag, l2Address }) => {
            try {
              await contactStorage.addEntry({
                name: tag,
                address: l2Address,
                addressKind: "aztec-l2",
                tag,
                verified: true,
              })
            } catch {
              // duplicate etc, no op
            }
          },
        }

        const scanner = new TransferEventScanner({
          source: createTransferEventSource({
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress,
          }),
          storage: asyncStorage,
          transactionStore: TransactionStorage.get(asyncStorage),
          // Always the Registry with a fresh manifest — the contact cache never vouches for a sender.
          tags: createTagForwardResolver(resolveTagViaRegistry),
          contacts,
          token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
        })
        scannerRef.current = scanner

        const context = { accountAddress, accountTag: identity.tag, networkId: rollupAddress }
        await scanner.start(context)
        if (cancelled) {
          scanner.stop()
          return
        }

        // Pull-to-refresh: one scan pass. order 1 mirrors the old hint poller slot.
        unregisterCatchUp = registerReceiveCatchUp(() => scanner.tickNow(), 1)

        // Ignore `inactive` (Control Center, call banners — transient).
        appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
          if (cancelled) return
          if (status === "background") {
            scanner.stop()
          } else if (status === "active") {
            void scanner
              .start(context)
              .catch((err) => logger.warn("[TransferScannerMount] resume failed:", err))
          }
        })
      } catch (err) {
        logger.warn("[TransferScannerMount] start failed:", err)
      }
    })()

    return () => {
      cancelled = true
      appStateSub?.remove()
      unregisterCatchUp?.()
      scannerRef.current?.stop()
      scannerRef.current = null
    }
  }, [tokenService, obsidionAccount, rollupAddress, obsidionWallet, asyncStorage])

  return null
}

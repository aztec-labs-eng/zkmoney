/**
 * XmtpInboxReceiverDriverMount — side-effect-only React component that
 * owns the runtime tie-in for `XmtpInboxReceiverDriver`.
 *
 * Why a component (not a plain singleton constructed in `_layout.tsx`):
 *   - The receiver depends on a live `TokenService`, which is only
 *     reachable from React via `useAssetContext`.
 *   - `currentAccount` needs `obsidionAccount.getAddress()` from
 *     `useAccountContext` and `rollupAddress` from `useAztecContext`.
 *   - Mounting under those providers is the only way to read them.
 *
 * The component renders nothing — it constructs the driver when all of
 * (`tokenService`, `obsidionAccount`, `rollupAddress`, XMTP `ready`) are
 * present, starts it, and pauses / resumes on `AppState` transitions.
 *
 * Unmount cleanup stops the driver and resets its singleton so a
 * fast-refresh re-mount gets a fresh instance.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  ContactStorage,
  TagService,
  TransactionStore,
  TransferReceiver,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  type IStorageAdapter,
  type TransactionStoreWrites,
} from "@obsidion/front-core"

import { ENS_GATEWAY_URL } from "../../config"
import { UserProfileStorage } from "../../profile/UserProfileStorage"
import { TagForwardResolverAdapter } from "./TagForwardResolverAdapter"
import { TokenServiceVerifierAdapter } from "./TokenServiceVerifierAdapter"
import { XmtpClientManager } from "./XmtpClientManager"
import { XmtpIdentityService } from "./XmtpIdentityService"
import {
  XmtpInboxReceiverDriver,
  type CurrentAccountInfo,
} from "./XmtpInboxReceiverDriver"

interface Props {
  asyncStorage: IStorageAdapter
}

export function XmtpInboxReceiverDriverMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress } = useAztecContext()

  // Refs let the driver's stable currentAccount closure read the latest
  // React-state values each cycle without restarting the driver.
  const obsidionAccountRef = useRef(obsidionAccount)
  const rollupAddressRef = useRef(rollupAddress)
  useEffect(() => {
    obsidionAccountRef.current = obsidionAccount
    rollupAddressRef.current = rollupAddress
  }, [obsidionAccount, rollupAddress])

  useEffect(() => {
    if (!tokenService || !obsidionAccount || !rollupAddress) return

    // Wait until the XMTP client is ready before constructing the driver —
    // listConversations / messagesAfter throw against an uninitialized
    // client. Subscribe and (re)build on transitions into `ready`.
    const manager = XmtpClientManager.getInstance()
    let active = true
    let driverStarted = false
    let appStateSub: { remove: () => void } | null = null

    const unsubscribe = manager.subscribe(async (state) => {
      if (!active) return
      if (state.status !== "ready") return
      if (driverStarted) return
      driverStarted = true

      const verifier = new TokenServiceVerifierAdapter(tokenService)
      const tagService = new TagService(ENS_GATEWAY_URL)
      const contactStorage = ContactStorage.get()
      const tags = new TagForwardResolverAdapter(contactStorage, tagService)

      // Inline ContactsByL2 adapter: ContactStorage doesn't expose an
      // address-keyed lookup, so we filter the entries list. L2 contacts
      // (addressKind unset or "aztec-l2") are the only ones with a `tag`.
      //
      // ⚠️⚠️⚠️ TESTING-ONLY ⚠️⚠️⚠️
      //   `registerL2` below is enabled here purely so `xmtp-bot
      //   send-payment` end-to-end tests produce tag-attributed rows /
      //   notifications instead of raw "0x… → truncated address" ones.
      //   See the big block in
      //   `packages/front-core/src/xmtp/TransferReceiver.ts` step 10 and
      //   the TODO note on `ContactsByL2.registerL2` in
      //   `packages/front-core/src/xmtp/receiverTypes.ts`.
      //
      // TODO(testing-only — replace with proper sender-recognition flow):
      //   Remove the `registerL2` field from this adapter and let
      //   `ContactsByL2` go back to a pure read-only lookup once the real
      //   unknown-sender UX ships (accept/reject bucket, naming, etc.).
      const contacts = {
        findByL2Address: async (addr: string): Promise<{ tag: string } | null> => {
          try {
            const entries = await contactStorage.getEntries()
            const needle = addr.toLowerCase()
            const match = entries.find(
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
        registerL2: async (args: { tag: string; l2Address: string }): Promise<void> => {
          // Best-effort. Re-check via getEntries first because the
          // receiver already did a findByL2Address miss; a race or a
          // duplicate-by-tag/name throw should be swallowed (the receiver
          // logs + falls back to the raw L2 address).
          try {
            await contactStorage.addEntry({
              name: args.tag,
              address: args.l2Address,
              addressKind: "aztec-l2",
              tag: args.tag,
              verified: true,
            })
          } catch {
            // Duplicate (address, tag, or name) — fine, contact already
            // exists in some form; the next receive will pick it up via
            // findByL2Address.
          }
        },
      }

      const store: TransactionStoreWrites = {
        findByTxHash: (txHash) => TransactionStore.findByTxHash(txHash),
        addIncomingTokenTransaction: (input) =>
          TransactionStore.addIncomingTokenTransaction(input),
      }

      // Real logger so `TransferReceiver`'s rejection / decoder warns
      // (`[TransferReceiver] verifier rejected { reason }`, etc.) surface
      // in the Metro console. Without this, the default noopLogger swallows
      // them and a rejected receive looks indistinguishable from a
      // never-received message — the watermark advances, no row appears,
      // and there's no breadcrumb explaining why.
      const receiverLogger = {
        warn: (message: string, context?: Record<string, unknown>) => {
          if (context) console.warn(message, context)
          else console.warn(message)
        },
      }

      const receiver = new TransferReceiver(verifier, tags, contacts, store, receiverLogger)

      const identity = new XmtpIdentityService()
      const currentAccount = async (): Promise<CurrentAccountInfo | null> => {
        const acct = obsidionAccountRef.current
        const rollup = rollupAddressRef.current
        if (!acct || !rollup) return null
        const l2Address = acct.getAddress().toString()

        // Tag resolution: `XmtpIdentityService.getRegisteredTag()` reads the
        // `xmtp.v1.registeredTag` key written by the current
        // `useOnboardingTagRegistration` hook. Users who onboarded via an
        // older build, or whose tag was claimed through any path that
        // didn't call `markRegistered`, won't have that key set even though
        // their tag is fully alive in `UserProfileStorage` (and visible in
        // `useSenderIdentity`). Fall through to the profile store so the
        // driver doesn't silently bail forever.
        const persistedTag = await identity.getRegisteredTag().catch(() => null)
        if (persistedTag) {
          return { tag: persistedTag, l2Address, rollupId: rollup }
        }
        try {
          const profile = await UserProfileStorage.get(l2Address).load()
          if (profile.tag) {
            return { tag: profile.tag, l2Address, rollupId: rollup }
          }
        } catch {
          // Profile storage read failures fall through to null below.
        }
        return null
      }

      const driver = XmtpInboxReceiverDriver.getOrCreate({
        xmtp: manager,
        receiver,
        currentAccount,
        asyncStorage,
        // TODO(testing-only): drop debug:true once the receive flow is
        // exercised end-to-end. Verbose per-cycle logs to diagnose why the
        // bot's payment isn't lighting the bell.
        debug: true,
      })

      await driver.start()

      // Pause polling while backgrounded; resume on foreground. Ignore
      // `inactive` (Control Center, call banners — transient).
      appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
        if (status === "background") driver.stop()
        else if (status === "active") void driver.start()
      })
    })

    return () => {
      active = false
      unsubscribe()
      appStateSub?.remove()
      XmtpInboxReceiverDriver.resetInstance()
    }
  }, [tokenService, obsidionAccount, rollupAddress, asyncStorage])

  return null
}

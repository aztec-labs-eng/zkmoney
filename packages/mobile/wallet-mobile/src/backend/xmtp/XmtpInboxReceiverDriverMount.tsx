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
  TransactionStorage,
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
import { XmtpInboxReceiverDriver, type CurrentAccountInfo } from "./XmtpInboxReceiverDriver"

interface Props {
  asyncStorage: IStorageAdapter
}

export function XmtpInboxReceiverDriverMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()

  // Refs let the driver's stable currentAccount closure read the latest
  // React-state values each cycle without restarting the driver.
  const obsidionAccountRef = useRef(obsidionAccount)
  const rollupAddressRef = useRef(rollupAddress)
  // `getSecretKey` is re-created on every render of `useAccount`, so binding
  // it as a useEffect dep churns the warm-start effect every render. Keep
  // the latest reference in a ref and read it lazily inside the IIFE.
  const getSecretKeyRef = useRef(getSecretKey)
  useEffect(() => {
    obsidionAccountRef.current = obsidionAccount
    rollupAddressRef.current = rollupAddress
    getSecretKeyRef.current = getSecretKey
  }, [obsidionAccount, rollupAddress, getSecretKey])

  console.log("[XmtpDriverMount] deps state", {
    tokenService: !!tokenService,
    obsidionAccount: !!obsidionAccount,
    rollupAddress: !!rollupAddress,
  })

  // Restore the XMTP client on warm start. The `XmtpClientManager` singleton
  // gets wiped on every Metro hot reload (and on cold start before any
  // onboarding code runs again), so without this effect the manager stays
  // `idle` and the driver's "wait for ready" subscription below never fires.
  // Idempotent: `ensureClient` no-ops once a client is built, and
  // `prepareXmtpIdentity` swallows errors via its result-status shape.
  //
  // Recovery: if the manager is stuck in `"error"` from a previous attempt
  // (e.g. a `Client.build` failure after a stale native DB lock), reset it
  // first so `ensureClient` actually re-runs `initializeClient` instead of
  // short-circuiting on the cached `client === null` + `state.status` mix.
  useEffect(() => {
    if (!obsidionAccount) {
      console.log("[XmtpDriverMount] warm-start eval", { reason: "no-account" })
      return
    }
    const manager = XmtpClientManager.getInstance()
    const status = manager.getState().status
    if (manager.isReady()) {
      console.log("[XmtpDriverMount] warm-start eval", { reason: "ready" })
      return
    }
    if (status === "initializing") {
      console.log("[XmtpDriverMount] warm-start eval", { reason: "initializing" })
      return
    }
    console.log("[XmtpDriverMount] warm-start eval", { reason: "kicking", status })
    let cancelled = false
    void (async () => {
      try {
        if (status === "error") {
          await manager.reset()
        }
        // SecureKeys.loadMasterSecret is not serialized on the native side —
        // concurrent JSI callers (DepositFlow, useAccount.getAccountContract,
        // etc.) can collide and one of them fails with KeyStoreError. If our
        // call lost the race, `authService.getSecretKey()` swallows the
        // error and returns undefined. Since `obsidionAccount` being truthy
        // proves the secret exists in the keystore, retry with backoff
        // instead of giving up — staying `idle` here strands the receiver
        // driver until the next manual reload.
        const secret = await loadSecretWithRetry(getSecretKeyRef, () => cancelled)
        console.log("[XmtpDriverMount] secret resolved", { ok: !!secret })
        if (!secret || cancelled) return
        const result = await new XmtpIdentityService().prepareXmtpIdentity(secret)
        console.log("[XmtpDriverMount] prepareXmtpIdentity result", {
          status: result.status,
        })
      } catch (err) {
        console.warn("[XmtpInboxReceiverDriverMount] warm-start XMTP bootstrap failed:", err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [obsidionAccount])

  useEffect(() => {
    console.log("[XmtpDriverMount] subscribe path eval", {
      ready: !!tokenService && !!obsidionAccount && !!rollupAddress,
    })
    if (!tokenService || !obsidionAccount || !rollupAddress) return

    // Wait until the XMTP client is ready before constructing the driver —
    // listConversations / messagesAfter throw against an uninitialized
    // client. Subscribe and (re)build on transitions into `ready`.
    const manager = XmtpClientManager.getInstance()
    let active = true
    let driverStarted = false
    let appStateSub: { remove: () => void } | null = null

    const ensureDriver = async (): Promise<void> => {
      if (!active) return
      if (driverStarted) return
      if (!obsidionWallet) return
      if (!manager.isReady()) return
      driverStarted = true

      const verifier = new TokenServiceVerifierAdapter(tokenService, obsidionWallet)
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

      // `.get(asyncStorage)` is idempotent: if app bootstrap already
      // constructed the singleton, this returns the existing instance and
      // ignores the adapter; otherwise it initializes here so the receive
      // pipeline doesn't depend on bootstrap ordering.
      const transactionStorage = TransactionStorage.get(asyncStorage)
      const store: TransactionStoreWrites = {
        findByTxHash: (txHash) => transactionStorage.findByTxHash(txHash),
        addIncomingTokenTransaction: (input) =>
          transactionStorage.addIncomingTokenTransaction(input),
      }

      // Real logger so `TransferReceiver`'s rejection / decoder warns
      // (`[TransferReceiver] verifier rejected { reason }`, etc.) surface
      // in the Metro console. Without this, the default noopLogger swallows
      // them and a rejected receive looks indistinguishable from a
      // never-received message — the cursor advances, no row appears,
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

      try {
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
        console.log("[XmtpDriverMount] driver started")

        // Pause polling while backgrounded; resume on foreground. Ignore
        // `inactive` (Control Center, call banners — transient).
        appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
          if (status === "background") driver.stop()
          else if (status === "active") void driver.start()
        })
      } catch (err) {
        // Reset so the next subscribe-fire (or remount) retries cleanly.
        driverStarted = false
        console.warn("[XmtpDriverMount] ensureDriver threw", err)
      }
    }

    const unsubscribe = manager.subscribe((state) => {
      console.log("[XmtpDriverMount] subscribe state seen", { status: state.status })
      if (state.status !== "ready") return
      void ensureDriver()
    })

    // Defensive double-call. `subscribe` already fires the listener
    // synchronously with current state, but if it raced past `ready`
    // earlier we'd still pick it up here. `ensureDriver` is idempotent.
    void ensureDriver()

    return () => {
      active = false
      unsubscribe()
      appStateSub?.remove()
      XmtpInboxReceiverDriver.resetInstance()
    }
  }, [tokenService, obsidionAccount, rollupAddress, asyncStorage])

  return null
}

/**
 * Retry `getSecretKey()` a few times with backoff. Each retry catches both a
 * thrown rejection AND a falsy return, since `authService.getSecretKey()`
 * may swallow native errors and return `undefined`. Bails immediately if
 * the caller flags `cancelled`.
 */
async function loadSecretWithRetry<T>(
  ref: { current: () => Promise<T | undefined> },
  isCancelled: () => boolean,
): Promise<T | undefined> {
  const delaysMs = [200, 400, 800, 1600]
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    if (isCancelled()) return undefined
    try {
      const value = await ref.current()
      if (value) return value
    } catch (err) {
      console.warn("[XmtpDriverMount] getSecretKey threw on attempt", attempt, err)
    }
    if (attempt === delaysMs.length) break
    await new Promise<void>((resolve) => setTimeout(resolve, delaysMs[attempt]))
  }
  return undefined
}

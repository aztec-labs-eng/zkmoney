/**
 * useSIPADepositFlow — the deposit flow on oxide's SIPA pipeline. Mirrors
 * the retired legacy hook's return contract so `app/(tabs)/index.tsx` can drive the
 * same four native screens (connect / detail / history / manual) with either
 * flow; the differences are all in the backing machinery:
 *
 *   - the deposit address is CCIP-resolved (`<tag>.<ensDomain>` against the
 *     oxide Registry) instead of gateway-minted — re-resolved fresh per
 *     deposit, single-use, retention-bound (~1 day),
 *   - sends enforce the protocol fee floor (`amount > depositFee` — the pool
 *     hard-reverts at or below it; a blocked send here is the only client
 *     guard, third-party senders have none),
 *   - WalletConnect sends go through the record-free `sendErc20Transfer`;
 *     EIP-681 deeplinks are built inline — no legacy tracker involvement,
 *   - progress comes from `SIPADepositStore` records, driven by the
 *     discovery→claim sync loop (`syncSipaDeposits`) plus a funding poll on
 *     the freshly-resolved address while the flow is open,
 *   - stuck deposits surface `recoverable` and can exit via `recoverDeposit`
 *     (EIP-191 recoverERC20 signed on-device, submitted by the connected
 *     wallet).
 *
 * Enabled only when the resolved oxide env carries the SIPA surface (the
 * `dev` manifest); the caller keeps the legacy flow wired otherwise.
 */

import { quotedDepositFee, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert, Linking, Share } from "react-native"
import * as Clipboard from "expo-clipboard"
import { ccipRequest, createPublicClient, formatUnits, http, type Address, type Hex } from "viem"
import { AztecAddress } from "@aztec/aztec.js/addresses"

import { useBottomSheet } from "../contexts/BottomSheetContext"
import { useWalletConnect } from "../contexts/WalletConnectContext"
import { useAccountContext, useAztecContext, useAssetContext } from "@obsidion/front-core"
import { WALLETS, walletProviderSlug, type ListedWallet } from "../wallet/wallets"
import { TARGET_CHAIN, TOKEN_DECIMALS } from "../wallet/config"
import { depositFeeProps } from "./depositFeeProps"
import { buildErc20TransferUri, buildErc20TransferUriWithoutAmount } from "../wallet/eip681"
import { clearReceiveEthReturnPending } from "../wallet/pendingReceiveEthReturn"
import { depositResolveErrorCopy } from "../onboarding/registrationPendingCopy"
import { L1_RPC_URL, NETWORK, toDeviceUrl } from "../config"
import { showErrorModal } from "../errors/errorModal"
import { asyncStorageAdapter } from "../platform"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createRegistrationSipaDeriver,
  deriveBootstrapKey,
  deriveOxideAccountAddress,
  deriveStealthKey,
  fetchSignupResolverOperator,
  getGenerationSipaBroadcasterArtifact,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
  runSipaRecovery,
  sipaDeployArgCandidates,
  SIPADepositStore,
  setupSipaDiscovery,
  syncSipaDeposits,
  type SIPADepositRecord,
  type SipaRecoverCandidate,
} from "@obsidion/front-core"
import { pendingRegistrationStore } from "../onboarding/pendingRegistrationStore"
import {
  Network,
  predictSIPA,
  readDepositFee,
  readDepositSIPAImplementation,
  readFpcFundingCut,
  readSipaFundingStatus,
  resolveSipaAddress,
  SIPABroadcasterContract,
} from "@obsidion/sdk"
import { withCanonicalToolchainLease } from "../platform/generationToolchain"
import type { WalletItemData } from "../../modules/native-ui"

import { COINBASE_WALLET_ID, truncateAddress } from "../wallet/wallets"
import { upsertDepositL1WalletContact } from "../platform/bridge"
import { logger } from "@/utils/logger"

/** The four native deposit screens this hook drives (owned here since the legacy hook retired). */
export type DepositStep = "connect" | "detail" | "history" | "manual"

/** How often the discovery→claim sync runs while the app is mounted. */
const SYNC_INTERVAL_MS = 20_000
/** Hard deadline on the CCIP resolve (the resolver proves per resolution). */
const RESOLVE_TIMEOUT_MS = 60_000
/** How often the freshly-resolved address is polled for funding while open. */
const FUNDING_POLL_MS = 10_000

interface UseSIPADepositFlowArgs {
  userTag: string
  onDepositComplete?: () => void
  /** Off ⇒ the hook renders inert props and runs no loops (legacy flow active). */
  enabled: boolean
}

export function useSIPADepositFlow({
  userTag,
  onDepositComplete,
  enabled,
}: UseSIPADepositFlowArgs) {
  const userTagRef = useRef(userTag)
  useEffect(() => {
    userTagRef.current = userTag
  }, [userTag])

  const walletConnect = useWalletConnect()
  const { getSecretKey, obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const { tokenService } = useAssetContext()
  const { setTabBarHidden, setDepositFlowStartHandler, setDepositFlowStartWithWalletHandler } =
    useBottomSheet()

  const publicClient = useMemo(
    () =>
      createPublicClient({
        chain: TARGET_CHAIN,
        transport: http(L1_RPC_URL, { batch: true, timeout: 10_000 }),
        // Sandbox only: the SIPA resolve is a CCIP read where the Registry reverts with
        // `OffchainLookup` carrying the resolver gateway URL set on-chain at deploy — localhost (the
        // dev Mac). viem takes the URLs verbatim, so on a physical device rewrite the host to the
        // LAN IP before the gateway fetch (itself a no-op on the simulator / without a dev-machine
        // IP). Testnet/mainnet resolve against the real remote gateway through viem's default CCIP.
        ...(NETWORK === Network.SANDBOX
          ? {
              ccipRead: {
                request: (params) => ccipRequest({ ...params, urls: params.urls.map(toDeviceUrl) }),
              },
            }
          : {}),
      }),
    [],
  )

  // ────────────────────────────────────────────────────────────────────────
  // State
  // ────────────────────────────────────────────────────────────────────────

  const [depositFlowVisible, setDepositFlowVisibleRaw] = useState(false)
  const [depositStep, setDepositStep] = useState<DepositStep>("connect")
  const [manualIsGenerating, setManualIsGenerating] = useState(false)
  const [sipaAddress, setSipaAddress] = useState<Address | null>(null)
  const [resolvedName, setResolvedName] = useState<string | null>(null)
  const [tuple, setTuple] = useState<OxideEnvTuple | null>(null)
  const [depositFeeFloor, setDepositFeeFloor] = useState<bigint | null>(null)
  const [fpcFundingCut, setFpcFundingCut] = useState<bigint | null>(null)
  // Mirrors of the two fee halves for stamping them onto the record at each
  // gross-`amount` write, without taking them as callback deps (they resolve late).
  const depositFeeFloorRef = useRef<bigint | null>(null)
  const fpcFundingCutRef = useRef<bigint | null>(null)
  const [selectedExternalWallet, setSelectedExternalWallet] = useState<ListedWallet | null>(null)
  const [viewingSipaAddress, setViewingSipaAddress] = useState<string | null>(null)
  const [sipaRecords, setSipaRecords] = useState<SIPADepositRecord[]>(() =>
    SIPADepositStore.get(asyncStorageAdapter).list(),
  )

  // ────────────────────────────────────────────────────────────────────────
  // Store subscription + completion bookkeeping
  // ────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!enabled) return
    const store = SIPADepositStore.get(asyncStorageAdapter)
    let cancelled = false
    void store.load().then(() => {
      if (!cancelled) setSipaRecords(store.list())
    })
    const unsubscribe = store.onListChanged((records) => {
      if (!cancelled) setSipaRecords(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [enabled])

  const completedRef = useRef(new Set<string>())
  useEffect(() => {
    if (!enabled || !onDepositComplete) return
    for (const record of sipaRecords) {
      const key = `${record.sipaAddress}:${record.inboxIndex ?? ""}`
      if (record.phase === "claimed" && !completedRef.current.has(key)) {
        completedRef.current.add(key)
        onDepositComplete()
      }
    }
  }, [enabled, sipaRecords, onDepositComplete])

  // ────────────────────────────────────────────────────────────────────────
  // Env tuple + fee floor
  // ────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void (async () => {
      try {
        const resolved = await loadOxideManifestTuple()
        if (cancelled) return
        setTuple(resolved)
        if (resolved.sipaFactory && resolved.pool && resolved.token) {
          const implementation = await depositSipaImplementation(
            publicClient as never,
            resolved.sipaFactory as Address,
            resolved.pool as Address,
          )
          const [fee, cut] = await Promise.all([
            readDepositFee(publicClient as never, implementation),
            readFpcFundingCut(publicClient as never, resolved.portal as Address),
          ])
          if (!cancelled) {
            setDepositFeeFloor(fee)
            depositFeeFloorRef.current = fee
            setFpcFundingCut(cut)
            fpcFundingCutRef.current = cut
          }
        }
      } catch (err) {
        logger.warn("[SIPADepositFlow] env tuple resolution failed:", err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, publicClient])

  /** The whole cost of depositing, for display and the send gate. Null until both reads land. */
  const quotedFee =
    depositFeeFloor != null && fpcFundingCut != null
      ? quotedDepositFee(depositFeeFloor, fpcFundingCut)
      : null

  // Fee patch stamped onto the record wherever the gross `amount` is written: the whole fee, with
  // the portal's cut alongside. Omitted, not cleared, while either read is still pending.
  const depositFeePatch = (): { fee?: string; fpcFundingCut?: string } => {
    const sweepFee = depositFeeFloorRef.current
    const cut = fpcFundingCutRef.current
    return sweepFee != null && cut != null
      ? { fee: quotedDepositFee(sweepFee, cut).toString(), fpcFundingCut: cut.toString() }
      : {}
  }

  // ────────────────────────────────────────────────────────────────────────
  // Discovery setup + claim sync loop
  // ────────────────────────────────────────────────────────────────────────

  const stealthKeyRef = useRef<ReturnType<typeof deriveStealthKey> | null>(null)
  const getStealthKey = useCallback(async () => {
    if (!stealthKeyRef.current) {
      const masterSecret = await getSecretKey()
      if (!masterSecret) throw new Error("Secret key not available")
      // Pass the Fr itself: deriveStealthKey hashes `input.toString()` and
      // needs the 0x-hex form the registration path used — a bigint's
      // decimal toString() silently derives a DIFFERENT key (recipientHash
      // mismatch → derived SIPA never matches the funded one).
      stealthKeyRef.current = deriveStealthKey(masterSecret)
    }
    return stealthKeyRef.current
  }, [getSecretKey])

  /** The user's L1 OxideAccount — every SIPA's recovery commitment binds to it. */
  const getOxideAccount = useCallback(async () => {
    if (!tuple) throw new Error("oxide manifest not loaded")
    const masterSecret = await getSecretKey()
    if (!masterSecret) throw new Error("Secret key not available")
    return deriveOxideAccountAddress(masterSecret, resolveOxideAccountFactory({ tuple }))
  }, [getSecretKey, tuple])

  const discoveryDoneRef = useRef(false)
  useEffect(() => {
    if (!enabled || !tuple || !obsidionWallet || !obsidionAccount || !tokenService) return
    let cancelled = false

    // The whole tick runs under the canonical lease: claim proving here binds the ambient
    // native fork, and a v4 exit flipping it mid-tick yields a wrong-fork proof silently.
    const runSync = () => withCanonicalToolchainLease(runSyncLeased)

    const runSyncLeased = async () => {
      try {
        if (!discoveryDoneRef.current) {
          const setup = await setupSipaDiscovery({
            pxe: obsidionWallet.pxe as never,
            node: obsidionWallet.node as never,
            publicClient: publicClient as never,
            tuple,
            network: NETWORK,
          })
          discoveryDoneRef.current = true
          logger.log(
            "[SIPADepositFlow] discovery wired: sender",
            setup.resolver.l2Address.slice(0, 12) + "…",
            "publisher",
            setup.broadcaster.toString().slice(0, 12) + "…",
          )
        }
        if (cancelled || !tuple.l2SipaBroadcaster || !tuple.token) return
        const stealthKey = await getStealthKey()
        const broadcaster = SIPABroadcasterContract.at(
          AztecAddress.fromStringUnsafe(tuple.l2SipaBroadcaster),
          await getGenerationSipaBroadcasterArtifact(),
          obsidionWallet as never,
        )
        const result = await syncSipaDeposits({
          publicClient: publicClient as never,
          node: obsidionWallet.node as never,
          broadcaster: broadcaster as never,
          tokenService: tokenService as never,
          store: SIPADepositStore.get(asyncStorageAdapter),
          tuple,
          recipient: obsidionAccount.getAddress() as never,
          stealthPublicKey: stealthKey.publicKey,
          oxideAccount: await getOxideAccount(),
          token: {
            address: tuple.token as Address,
            symbol: WALLET_TOKEN_SYMBOL,
            decimals: TOKEN_DECIMALS,
          },
          l1ChainId: TARGET_CHAIN.id,
          // Deposit-attested contact for the on-chain-proven funder — covers the
          // EIP-681/manual/third-party paths the WC send-path upsert can't see.
          onFundingWalletDetected: upsertDepositL1WalletContact,
        })
        // Log only when the tick did something — a quiet loop stays quiet.
        if (
          result.claimed ||
          result.pendingSettlement ||
          result.recoverable ||
          result.reconciled ||
          result.failed
        ) {
          logger.log(
            `[SIPADepositFlow] sync: discovered=${result.discovered} claimed=${result.claimed} ` +
              `pendingSettlement=${result.pendingSettlement} recoverable=${result.recoverable} ` +
              `reconciled=${result.reconciled} failed=${result.failed}`,
          )
        }
      } catch (err) {
        logger.warn("[SIPADepositFlow] sync failed (will retry):", err)
      }
    }

    void runSync()
    const interval = setInterval(() => void runSync(), SYNC_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [
    enabled,
    tuple,
    obsidionWallet,
    obsidionAccount,
    tokenService,
    publicClient,
    getStealthKey,
    getOxideAccount,
  ])

  // ────────────────────────────────────────────────────────────────────────
  // Flow navigation
  // ────────────────────────────────────────────────────────────────────────

  const setDepositFlowVisible = useCallback(
    (visible: boolean) => {
      setDepositFlowVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  /**
   * Resolve a fresh SIPA address for this deposit. Always re-resolves: the
   * resolver mints a new (day, nonce) per resolution, so each deposit gets
   * its own single-use address (linkability parity with the legacy fresh
   * stealth address), and a stale resolution may have aged past the
   * resolver's retention window.
   */
  /**
   * The sender-wallet display identity as currently known. Evaluated at
   * resolve time AND again at send time — the pre-warm resolve usually runs
   * before any wallet is connected (openDepositFlow even disconnects first),
   * so the resolve-time snapshot is typically empty and the send-time stamp
   * is what threads the record under the funding wallet.
   */
  const senderWalletIdentity = useCallback(() => {
    const walletImageUrl = walletConnect.connectedWalletId
      ? WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url
      : selectedExternalWallet?.image_url
    return {
      walletName: selectedExternalWallet?.name ?? walletConnect.connectedWalletName ?? undefined,
      walletAddress: walletConnect.connectedAddress ?? undefined,
      walletProvider:
        walletProviderSlug(
          selectedExternalWallet?.id ?? walletConnect.connectedWalletId ?? undefined,
        ) ?? undefined,
      walletImageUrl,
    }
  }, [walletConnect, selectedExternalWallet])

  const resolveFreshAddress = useCallback(async (): Promise<Address> => {
    const tag = userTagRef.current
    if (!tag) throw new Error("Tag not ready yet")
    if (!tuple?.sipaResolver || !tuple.ensDomain) {
      throw new Error("oxide manifest not resolved yet")
    }
    const name = `${tag}.${tuple.ensDomain}`
    const address = await resolveSipaAddress(
      publicClient as never,
      tuple.sipaResolver as Address,
      name,
    )
    setSipaAddress(address)
    setResolvedName(name)

    // Record the self-initiated deposit at `resolved` (hidden from threads
    // until something observable happens), attributed to the sender wallet
    // when one is connected.
    const store = SIPADepositStore.get(asyncStorageAdapter)
    await store.upsert(
      address,
      { phase: "resolved" },
      {
        recipientL2Address: obsidionAccount?.getAddress().toString() ?? "",
        // The self flow doesn't know message_secret (the resolver holds it
        // until broadcast); discovery fills it in when the note arrives.
        messageSecret: "",
        recipientHash: "",
        l1ChainId: TARGET_CHAIN.id,
        amount: "0",
        tokenSymbol: WALLET_TOKEN_SYMBOL,
        startTime: Date.now(),
        resolvedName: name,
        tokenAddress: tuple.token as Address | undefined,
        ...senderWalletIdentity(),
      },
    )
    return address
  }, [tuple, publicClient, senderWalletIdentity, obsidionAccount])

  /**
   * Deduplicated resolve with a hard deadline. The CCIP resolve is SLOW —
   * the resolver generates a ZK proof per resolution (tens of seconds) — so
   * navigation must never block on it, concurrent callers must share one
   * resolution (each resolve mints a fresh single-use address; racing two
   * would fork the flow across two addresses), and a hung resolver fetch
   * must surface as an error instead of wedging the flow.
   */
  const resolveInFlightRef = useRef<Promise<Address> | null>(null)
  const ensureResolvedAddress = useCallback((): Promise<Address> => {
    if (resolveInFlightRef.current) return resolveInFlightRef.current
    const deadline = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("Deposit address resolution timed out")),
        RESOLVE_TIMEOUT_MS,
      ),
    )
    const attempt = Promise.race([resolveFreshAddress(), deadline]).finally(() => {
      resolveInFlightRef.current = null
    })
    resolveInFlightRef.current = attempt
    return attempt
  }, [resolveFreshAddress])

  // Pre-warm the resolve the moment the flow needs an address (open,
  // deposit-again): the resolver proves per resolution (tens of seconds), so
  // starting here overlaps the wait with the wallet handshake + amount entry
  // and the confirm tap usually finds the address already resolved. Failures
  // only warn — the confirm/manual paths re-resolve and own the error UX.
  useEffect(() => {
    if (!enabled || !depositFlowVisible || !tuple || sipaAddress) return
    void ensureResolvedAddress().catch((err) =>
      logger.warn("[SIPADepositFlow] pre-warm resolve failed (will retry on demand):", err),
    )
  }, [enabled, depositFlowVisible, tuple, sipaAddress, ensureResolvedAddress])

  const enterDepositDetail = useCallback(() => {
    // Navigate immediately (parity with the legacy flow's instant
    // connect → amount transition); the resolve continues in the background
    // and the send path awaits it.
    setDepositStep("detail")
    void ensureResolvedAddress().catch((err) => {
      logger.error("[SIPADepositFlow] resolve failed:", err)
      showErrorModal({ ...depositResolveErrorCopy(), context: "deposit:resolve" })
      // Only unwind if the user is still on this attempt's amount screen.
      setDepositStep((step) => (step === "detail" ? "connect" : step))
    })
  }, [ensureResolvedAddress])

  const handleTransferManually = useCallback(async () => {
    setManualIsGenerating(true)
    try {
      await ensureResolvedAddress()
      setDepositStep("manual")
    } catch (err) {
      logger.error("[SIPADepositFlow] manual resolve failed:", err)
      showErrorModal({ ...depositResolveErrorCopy(), context: "deposit:manual-resolve" })
    } finally {
      setManualIsGenerating(false)
    }
  }, [ensureResolvedAddress])

  const openDepositFlow = useCallback(async () => {
    // Disarm any Receive-from-Eth return-redirect the user armed then abandoned,
    // so this flow's own wallet return lands on Home instead of /receive.
    clearReceiveEthReturnPending()
    try {
      await walletConnect.disconnect()
    } catch (err) {
      logger.warn("[SIPADepositFlow] disconnect before open failed:", err)
    }
    setSipaAddress(null)
    setResolvedName(null)
    setViewingSipaAddress(null)
    setSelectedExternalWallet(null)
    resolveInFlightRef.current = null
    walletConnect.resetTransaction()
    setDepositStep("connect")
    setDepositFlowVisible(true)
  }, [walletConnect, setDepositFlowVisible])

  // Cross-tab entry handlers (Activity tab / NewPayment sheet). Registered
  // only while this flow is the active one.
  useEffect(() => {
    if (!enabled) return
    setDepositFlowStartHandler(openDepositFlow)
  }, [enabled, setDepositFlowStartHandler, openDepositFlow])

  useEffect(() => {
    if (!enabled) return
    setDepositFlowStartWithWalletHandler(async (wallet) => {
      clearReceiveEthReturnPending()
      try {
        await walletConnect.disconnect()
      } catch {}
      setSelectedExternalWallet(null)
      walletConnect.resetTransaction()
      setDepositStep("connect")
      walletConnect.connect(wallet)
      setDepositFlowVisible(true)
    })
  }, [enabled, setDepositFlowStartWithWalletHandler, walletConnect, setDepositFlowVisible])

  // ────────────────────────────────────────────────────────────────────────
  // Sends
  // ────────────────────────────────────────────────────────────────────────

  /** Enforce the protocol fee floor before any send. Returns true when ok. */
  const checkFeeFloor = useCallback(
    (amount: string): boolean => {
      // The floor is unknown until both halves land — let the chain arbitrate until then.
      if (depositFeeFloor === null || fpcFundingCut === null) return true
      try {
        const raw = BigInt(Math.round(Number(amount) * 10 ** TOKEN_DECIMALS))
        const quoted = quotedDepositFee(depositFeeFloor, fpcFundingCut)
        if (raw > quoted) return true
        const floorHuman = formatUnits(quoted, TOKEN_DECIMALS)
        showErrorModal({
          title: "Amount too small",
          message: `Deposits must exceed the ${floorHuman} ${WALLET_TOKEN_SYMBOL} deposit fee. Smaller amounts leave nothing to credit and would need manual recovery.`,
          context: "deposit:fee-floor",
        })
        return false
      } catch {
        return true
      }
    },
    [depositFeeFloor, fpcFundingCut],
  )

  const handleDepositAddFunds = useCallback(
    async (event: { nativeEvent: { amount: string } }) => {
      const amount = event.nativeEvent.amount
      if (!checkFeeFloor(amount)) return
      try {
        // The background resolve started on connect may still be running —
        // show the pending state and wait for it rather than bailing.
        let address = sipaAddress
        if (!address) {
          walletConnect.beginAwaitingSignature(amount)
          address = await ensureResolvedAddress()
        }
        if (selectedExternalWallet) {
          // EIP-681 deeplink path (Coinbase, etc.) — no callback; funding is
          // observed by the flow's polling / the broadcast note. Stamp the
          // sender identity now (the pre-warm resolve ran before the wallet
          // was chosen, so the record is unattributed until here).
          const store = SIPADepositStore.get(asyncStorageAdapter)
          await store.upsert(address, {
            phase: store.get(address)?.phase ?? "resolved",
            ...senderWalletIdentity(),
          })
          const uri = buildErc20TransferUri({
            token: (tuple?.token ?? "") as Address,
            chainId: TARGET_CHAIN.id,
            to: address,
            amount,
            decimals: TOKEN_DECIMALS,
          })
          walletConnect.beginAwaitingSignature(amount)
          const canOpen = await Linking.canOpenURL(uri)
          if (!canOpen) {
            walletConnect.markTxFailed("No wallet installed that can open ethereum: URLs")
            throw new Error("No EIP-681 handler installed")
          }
          await Linking.openURL(uri)
          return
        }

        const fundedAddress = address
        const hash = await walletConnect.sendErc20Transfer(fundedAddress, amount)
        // The hash is enough to show the pending card in the thread — flip
        // the record visible NOW (mirrors the legacy l1_pending record on
        // send), stamped with the sender identity the pre-warm resolve
        // didn't have (it ran before the wallet connected); the receipt
        // confirms it to funded (or fails it) behind the navigation.
        // broadcast/sweep/claim progression comes from the sync loop.
        const identity = senderWalletIdentity()
        await SIPADepositStore.get(asyncStorageAdapter).upsert(fundedAddress, {
          phase: "funding",
          amount,
          ...depositFeePatch(),
          ...identity,
        })
        // Persist the funding wallet as a deposit-attested contact — the
        // legacy tracker did this via the gateway's funding detection; on
        // SIPA the send itself is the proof of who funded.
        if (identity.walletAddress) {
          void upsertDepositL1WalletContact({
            address: identity.walletAddress,
            walletName: identity.walletName,
            walletImageUrl: identity.walletImageUrl,
            walletProvider: identity.walletProvider,
            lastUsedAt: Date.now(),
          }).catch((err) => logger.warn("[SIPADepositFlow] contact upsert failed:", err))
        }
        void publicClient
          .waitForTransactionReceipt({ hash: hash as Hex })
          .then(async (receipt) => {
            // Only settle the funding stage — the sync loop may already have
            // advanced the record (broadcast/sweeping/claimed) and a late
            // receipt must not drag it backwards.
            const store = SIPADepositStore.get(asyncStorageAdapter)
            const current = store.get(fundedAddress)?.phase
            if (current !== "funding" && current !== "resolved") return
            await store.upsert(
              fundedAddress,
              receipt.status === "success"
                ? { phase: "funded", amount, ...depositFeePatch() }
                : { phase: "failed", error: "Funding transaction reverted" },
            )
          })
          .catch((err) => logger.warn("[SIPADepositFlow] receipt wait failed:", err))
        setViewingSipaAddress(null)
        setDepositStep("history")
      } catch (err: unknown) {
        const message =
          (err as { shortMessage?: string; message?: string })?.shortMessage ??
          (err as { message?: string })?.message ??
          "Transaction failed"
        walletConnect.markTxFailed(message)
        showErrorModal({ title: "Transaction error", message, context: "deposit:send" })
      }
    },
    [
      sipaAddress,
      checkFeeFloor,
      ensureResolvedAddress,
      senderWalletIdentity,
      selectedExternalWallet,
      tuple,
      walletConnect,
      publicClient,
    ],
  )

  // ────────────────────────────────────────────────────────────────────────
  // Funding poll (manual/eip681 paths) — parity with the legacy gateway
  // detection: while the flow shows a resolved-but-unfunded address, watch
  // its L1 balance and advance to the progress thread once funds land.
  // ────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!enabled || !depositFlowVisible || !sipaAddress) return
    if (depositStep !== "manual" && depositStep !== "detail") return
    if (!tuple?.token || !tuple.sipaFactory || !tuple.pool) return
    // The sweepable window prices against the portal's cut; wait for it.
    const cut = fpcFundingCut
    if (cut === null) return

    const interval = setInterval(() => {
      void (async () => {
        try {
          const implementation = await depositSipaImplementation(
            publicClient as never,
            tuple.sipaFactory as never,
            tuple.pool as never,
          )
          const funding = await readSipaFundingStatus(publicClient as never, {
            sipa: sipaAddress as never,
            token: tuple.token as never,
            implementation: implementation as never,
            fpcFundingCut: cut,
          })
          if (funding.balance > 0n) {
            await SIPADepositStore.get(asyncStorageAdapter).upsert(sipaAddress, {
              phase: funding.sweepable ? "funded" : "recoverable",
              amount: formatUnits(funding.balance, TOKEN_DECIMALS),
              fee: (funding.fee + funding.fpcFundingCut).toString(),
              fpcFundingCut: funding.fpcFundingCut.toString(),
            })
            setDepositStep("history")
          }
        } catch (err) {
          logger.warn("[SIPADepositFlow] funding poll failed:", err)
        }
      })()
    }, FUNDING_POLL_MS)
    return () => clearInterval(interval)
  }, [enabled, depositFlowVisible, depositStep, sipaAddress, tuple, publicClient, fpcFundingCut])

  // Auto-navigate connect → detail on WalletConnect handshake (transition
  // only — returning to the connect step while still connected must not
  // bounce forward). The ref latches to "connected" ONLY when the navigation
  // actually fires: `connectionStatus` and `connectedAddress` arrive in
  // separate context updates, so an unconditional latch consumes the rising
  // edge on the status-only render and the address render then sees
  // wasConnected=true — the flow wedges on the connect screen.
  const prevConnectionStatus = useRef(walletConnect.connectionStatus)
  useEffect(() => {
    const wasConnected = prevConnectionStatus.current === "connected"
    if (walletConnect.connectionStatus !== "connected") {
      prevConnectionStatus.current = walletConnect.connectionStatus
      return
    }
    if (
      enabled &&
      depositFlowVisible &&
      depositStep === "connect" &&
      !wasConnected &&
      walletConnect.connectedAddress
    ) {
      prevConnectionStatus.current = "connected"
      enterDepositDetail()
    }
  }, [
    enabled,
    depositFlowVisible,
    depositStep,
    walletConnect.connectionStatus,
    walletConnect.connectedAddress,
    enterDepositDetail,
  ])

  // ────────────────────────────────────────────────────────────────────────
  // Recovery
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Run the recoverERC20 exit for a `recoverable` record. Needs a connected
   * wallet: it both submits the tx (any EOA can) and receives the funds.
   */
  const recoverDeposit = useCallback(
    async (record: SIPADepositRecord) => {
      if (!record.messageSecret) {
        Alert.alert(
          "Recovery not ready",
          "This deposit's note hasn't been discovered yet — recovery needs its message secret.",
        )
        return
      }
      const target = walletConnect.connectedAddress as Address | null
      if (!target) {
        Alert.alert("Connect a wallet", "Recovery sends the funds to a connected L1 wallet.")
        return
      }
      if (!tuple?.token) return
      try {
        const stealthKey = await getStealthKey()
        const deployments =
          tuple.sipaFactory && tuple.pool && tuple.rollupVersion
            ? [
                {
                  sipaFactory: tuple.sipaFactory as Address,
                  pool: tuple.pool as Address,
                  rollupVersion: BigInt(tuple.rollupVersion),
                  implementation: await readDepositSIPAImplementation(
                    publicClient as never,
                    tuple.sipaFactory as Address,
                  ),
                },
              ]
            : []
        // A registration SIPA commits to the registration intent, which the pending record does
        // not persist — re-derive its deploy args from the master secret.
        const pending = pendingRegistrationStore()
          .list()
          .find((r) => r.sipaAddress.toLowerCase() === record.sipaAddress.toLowerCase())
        const registration: SipaRecoverCandidate[] = []
        if (pending && tuple.sipaFactory) {
          const masterSecret = await getSecretKey()
          if (!masterSecret) throw new Error("Secret key not available")
          const resolverOperator = await fetchSignupResolverOperator(
            publicClient as never,
            tuple,
            NETWORK,
          )
          const env = oxideEnvFromTuple(tuple, {
            resolverOperator,
            l1ChainId: TARGET_CHAIN.id,
            accountFactory: resolveOxideAccountFactory({ tuple }),
          })
          const derive = createRegistrationSipaDeriver({
            publicClient: publicClient as never,
            env,
            tuple,
            network: NETWORK,
          })
          const derivation = await derive({
            owner: pending.account as Address,
            nameHash: pending.nameHash,
            l2Address: pending.l2Address,
            beneficiaryId: pending.beneficiaryId,
            masterSecret,
          })
          registration.push({
            sipaFactory: tuple.sipaFactory as Address,
            args: derivation.sipaArgs,
          })
        }
        const masterSecretForRecovery = await getSecretKey()
        if (!masterSecretForRecovery) throw new Error("Secret key not available")
        const hash = await runSipaRecovery({
          record,
          bootstrap: deriveBootstrapKey(masterSecretForRecovery),
          target,
          token: tuple.token as Address,
          chainId: TARGET_CHAIN.id,
          deployment: {
            readDeployed: async (sipa) =>
              ((await publicClient.getCode({ address: sipa as Hex })) ?? "0x") !== "0x",
            candidates: [...sipaDeployArgCandidates(record, deployments), ...registration],
            predict: (candidate) =>
              predictSIPA(
                publicClient as never,
                candidate.sipaFactory,
                candidate.args.implementation,
                candidate.args.intentHash,
                candidate.args.recoveryCommitment,
                candidate.args.rollupVersion,
                candidate.args.resweepable,
              ),
          },
          sendTransaction: (to, data) => walletConnect.sendL1Transaction(to, data),
          waitForReceipt: async (txHash) => {
            const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash as Hex })
            return receipt.status === "success"
          },
          store: SIPADepositStore.get(asyncStorageAdapter),
        })
        Alert.alert("Recovered", `Funds sent to your wallet.\n${hash.slice(0, 18)}…`)
      } catch (err) {
        const message = (err as { message?: string })?.message ?? "Recovery failed"
        showErrorModal({ title: "Recovery failed", message, context: "deposit:recovery" })
      }
    },
    [walletConnect, tuple, getStealthKey, getSecretKey, publicClient],
  )

  // ────────────────────────────────────────────────────────────────────────
  // Props for the native screens
  // ────────────────────────────────────────────────────────────────────────

  const walletsForUI: WalletItemData[] = useMemo(
    () =>
      WALLETS.map((w) => ({
        id: w.id,
        name: w.name,
        imageUrl: w.image_url,
        isConnected:
          walletConnect.connectionStatus === "connected" &&
          walletConnect.connectedWalletId === w.id,
        isRecent: false,
      })),
    [walletConnect.connectionStatus, walletConnect.connectedWalletId],
  )

  const handleWalletTap = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      const wallet = WALLETS.find((w) => w.id === event.nativeEvent.id)
      if (!wallet) return
      if (wallet.id === COINBASE_WALLET_ID) {
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        setSelectedExternalWallet(wallet)
        enterDepositDetail()
        return
      }
      if (
        walletConnect.connectionStatus === "connected" &&
        walletConnect.connectedWalletId === wallet.id
      ) {
        enterDepositDetail()
      } else {
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        setSelectedExternalWallet(null)
        walletConnect.connect(wallet)
      }
    },
    [walletConnect, enterDepositDetail],
  )

  const handleOtherWalletsTap = useCallback(async () => {
    if (walletConnect.connectionStatus === "connected") {
      await walletConnect.disconnect()
    }
    walletConnect.connect()
  }, [walletConnect])

  const manualTransferQrPayload = useMemo(() => {
    if (!sipaAddress || !tuple?.token) return ""
    return buildErc20TransferUriWithoutAmount({
      token: tuple.token as Address,
      chainId: TARGET_CHAIN.id,
      to: sipaAddress,
    })
  }, [sipaAddress, tuple])

  const handleCopyDepositAddress = useCallback(async () => {
    if (!sipaAddress) return
    try {
      await Clipboard.setStringAsync(sipaAddress)
    } catch (err) {
      logger.warn("[SIPADepositFlow] clipboard copy failed:", err)
    }
  }, [sipaAddress])

  const handleShareDepositAddress = useCallback(async () => {
    if (!manualTransferQrPayload) return
    try {
      await Share.share({ message: manualTransferQrPayload })
    } catch (err) {
      logger.warn("[SIPADepositFlow] share failed:", err)
    }
  }, [manualTransferQrPayload])

  const handleDepositAgain = useCallback(() => {
    walletConnect.resetTransaction()
    setViewingSipaAddress(null)
    // Each deposit gets a fresh single-use address — drop the previous one
    // before re-entering so the send path resolves anew.
    setSipaAddress(null)
    enterDepositDetail()
  }, [walletConnect, enterDepositDetail])

  const handleDepositBack = useCallback(() => {
    setDepositFlowVisible(false)
    setDepositStep("connect")
    setViewingSipaAddress(null)
    setSelectedExternalWallet(null)
  }, [setDepositFlowVisible])

  const walletThreadIdentity = useMemo(() => {
    const lookupKey = viewingSipaAddress?.toLowerCase() ?? sipaAddress?.toLowerCase() ?? null
    const record = lookupKey
      ? sipaRecords.find((r) => r.sipaAddress.toLowerCase() === lookupKey && r.phase !== "resolved")
      : null

    const walletAddressFull = record?.walletAddress ?? walletConnect.connectedAddress ?? ""
    return {
      walletName:
        record?.walletName ??
        selectedExternalWallet?.name ??
        walletConnect.connectedWalletName ??
        "Wallet",
      walletAddress: walletAddressFull ? truncateAddress(walletAddressFull) : "",
      walletAddressFull,
      walletProvider:
        record?.walletProvider ??
        walletProviderSlug(
          selectedExternalWallet?.id ?? walletConnect.connectedWalletId ?? undefined,
        ) ??
        "unknown",
      walletImageUrl:
        record?.walletImageUrl ??
        selectedExternalWallet?.image_url ??
        walletConnect.connectedWalletIcon ??
        WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
    }
  }, [
    viewingSipaAddress,
    sipaAddress,
    sipaRecords,
    selectedExternalWallet,
    walletConnect.connectedAddress,
    walletConnect.connectedWalletName,
    walletConnect.connectedWalletId,
    walletConnect.connectedWalletIcon,
  ])

  const connectWalletProps = {
    wallets: walletsForUI,
    connectionStatus: walletConnect.connectionStatus,
    connectedWalletId: walletConnect.connectedWalletId ?? undefined,
    onWalletTap: handleWalletTap,
    onOtherWalletsTap: handleOtherWalletsTap,
    onTransferManuallyTap: handleTransferManually,
    onBack: () => setDepositFlowVisible(false),
  }

  const walletDetailProps = {
    walletName: selectedExternalWallet?.name ?? walletConnect.connectedWalletName ?? "Wallet",
    walletAddress: selectedExternalWallet
      ? ""
      : truncateAddress(walletConnect.connectedAddress ?? ""),
    walletImageUrl:
      selectedExternalWallet?.image_url ??
      walletConnect.connectedWalletIcon ??
      WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
    recipientName: userTag ? userTag : "You",
    recipientHandle: userTag ? `@${userTag}.zk.money` : "",
    balance:
      walletConnect.balance !== null ? `$${parseFloat(walletConnect.balance).toFixed(4)}` : "—",
    balanceLoading: walletConnect.balanceStatus === "loading",
    currency: WALLET_TOKEN_SYMBOL,
    txStatus: walletConnect.txStatus,
    ...depositFeeProps(quotedFee, TOKEN_DECIMALS),
    onAddFundsTap: handleDepositAddFunds,
    onAmountChipTap: () => {},
    onBack: () => setDepositStep("connect"),
  }

  const manualTransferProps = {
    depositAddress: sipaAddress ?? "",
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    networkName: NETWORK === Network.SANDBOX ? "Anvil (Local)" : "Ethereum",
    qrPayload: manualTransferQrPayload,
    isGenerating: manualIsGenerating,
    ...depositFeeProps(quotedFee, TOKEN_DECIMALS),
    validityNote:
      "Single-use address — send once, within 24 hours. Get a fresh one for the next deposit.",
    onCopyTap: handleCopyDepositAddress,
    onShareTap: handleShareDepositAddress,
    onRefreshTap: handleTransferManually,
    onBack: () => setDepositStep("connect"),
  }

  return {
    depositFlowVisible,
    depositStep,
    openDepositFlow,
    connectWalletProps,
    walletDetailProps,
    walletThreadIdentity,
    manualTransferProps,
    handleDepositAgain,
    handleDepositBack,
    /** SIPA records for the wallet-mode thread + recovery entry points. */
    sipaRecords,
    resolvedName,
    recoverDeposit,
  }
}

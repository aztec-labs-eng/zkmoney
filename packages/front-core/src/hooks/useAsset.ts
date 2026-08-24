import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useEffect, useMemo, useRef, useState } from "react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  AccountStorage,
  BalanceStorage,
  TokenPriceStorage,
  TokenStorage,
  TransactionStorage,
  WithdrawalStorage,
  type WithdrawalRecord,
  getTokenServiceFactory,
  globalEventEmitter,
} from "src/core"
import {
  TokenService,
  Token,
  ContractService,
  ContractName,
  Network,
  tokenDecimalsForNetwork,
  type TeeSigner,
} from "@obsidion/sdk"
import { type TeeSignerSource } from "src/tee/teeSignerSource"
import { Asset, Transaction } from "src/types"
import { useCachedRecords } from "./useCachedRecords"
import { useAccountContext, useAztecContext } from "src/contexts"
import { compAddrToAztecAddr, resolveAssetConstants, type AssetConstants } from "src/utils"
import { isWalletTokenSymbol } from "src/utils/tokenIdentity"
import { logger } from "src/utils/logger"

export type LoadAssetsOptions = {
  tokensToUpdateBalance?: Token[]
  bypassLoadingCheck?: boolean
  tokenService?: TokenService
}

let bypassLoadingCheckCounter = 0

// Bounds one TEE connect attempt (enclave attestation fetch + L1 binding
// reads, possibly through proxies) so a hung fetch becomes a retryable
// failure instead of a permanently disconnected signer.
const TEE_CONNECT_TIMEOUT_MS = 60_000

const withTimeout = <T>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    }),
  ])
}

export type UseAssetOptions = {
  initialTokensToLoad?: string[]
  /** Bridge-relayer URL for fetching the relayer's L2 sender address */
  relayerUrl?: string
  /** Extra headers sent on every relayer request (e.g. dev tier's edge shared-secret). */
  relayerHeaders?: Record<string, string>
  /** Injectable source for the background TEE signer connect (attested oxide
   *  enclave on testnet/mainnet, local relayer proxy on sandbox). The hook is
   *  environment-agnostic — the app picks the source. **Must be a stable
   *  reference** (module-level or memoised); the connect effect re-runs when
   *  this changes, so a per-render new object would reconnect every render.
   *  Omit to skip the TEE connect entirely. */
  teeSignerSource?: TeeSignerSource
}

export const useAsset = (options?: UseAssetOptions) => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { obsidionAccount } = useAccountContext()

  // Per-network display/decimals table. `currentNetwork` is always set before
  // any asset work runs (wallet init gates on it), so the fallback is an inert
  // placeholder for the pre-network render.
  const assetConstants = resolveAssetConstants(currentNetwork?.type ?? Network.SANDBOX)

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [teeSigner, setTeeSignerState] = useState<TeeSigner | undefined>(undefined)
  const [globalTokens, setGlobalTokens] = useState<Token[]>([])

  // Read through a nullable accessor: `tokenAddress` throws before the address
  // resolves, and optional chaining does not guard a throwing getter.
  const activeTokenAddress = useMemo(
    () => tokenService?.tokenAddressOrNull?.toString() ?? null,
    [tokenService],
  )

  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [assetsLoading, setAssetsLoading] = useState(false)

  // Bumped when TokenService init fails so the effect below retries —
  // otherwise a rejected `TokenService.create` leaves `tokenService` null
  // forever (the effect deps never change again). Retries back off
  // exponentially (4s doubling to a 60s cap).
  const [tokenInitRetryTick, setTokenInitRetryTick] = useState(0)
  const retryAttemptRef = useRef(0)

  // True once an on-chain balance fetch has succeeded this session. Cached
  // cold-start hydration deliberately does NOT set it: consumers gate
  // balance-dependent UI (overspend checks) on live-confirmed values only,
  // and the init-retry below keeps re-driving until a live fetch lands.
  // Ref mirror because the retry effect must not re-run on this state.
  const [liveAssetsLoaded, setLiveAssetsLoaded] = useState(false)
  const liveAssetsLoadedRef = useRef(false)

  // Scopes BalanceStorage entries so a cached balance can never surface for a
  // different network or account (the contract-reset flow that clears stale
  // state is user-confirmation-gated, so hydration can't rely on it).
  const balanceScope = (accountCompAddress: string) =>
    `${currentNetwork?.type}:${accountCompAddress}`

  // Cache-first balances: BalanceStorage is a CachedRecordSource, so the
  // last-known values hydrate through the shared useCachedRecords read and a
  // returning user sees their previous balance instead of $0 while wallet/PXE
  // init and the first on-chain fetch are in flight.
  const balanceStorage = useMemo(() => BalanceStorage.get(), [])
  const { records: cachedBalances, hydrated: balancesHydrated } = useCachedRecords(balanceStorage)

  // Fill-only derivation of the cached records into assets: an on-chain
  // result is always fresher and must never be clobbered, and a fresh install
  // with nothing cached for this scope keeps `assets` null (loading, not a
  // fabricated $0). Re-runs when the network loads or records land, so no
  // ordering of storage reads vs network init can skip hydration.
  useEffect(() => {
    if (!balancesHydrated || assets !== null || !currentNetwork) return
    let cancelled = false
    void (async () => {
      const account = await AccountStorage.get().getAccount()
      if (!account || cancelled) return
      const scope = balanceScope(account.completeAddress)
      const balances: { [key: string]: bigint } = {}
      for (const record of cachedBalances) {
        if (record.scope !== scope) continue
        try {
          balances[record.tokenAddress] = BigInt(record.balance)
        } catch {
          // Corrupt record — skip rather than poison the whole hydration.
        }
      }
      if (Object.keys(balances).length === 0) return
      const tokens = await TokenStorage.get().getTokens()
      const assetsWithBalances = tokens
        .map((token) => createAssetWithBalance(token, true, balances))
        .filter((asset) => asset.balance > 0)
        .sort((a, b) => a.symbol.localeCompare(b.symbol))
      if (cancelled || assetsWithBalances.length === 0) return
      setAssets((prev) => prev ?? assetsWithBalances)
    })()
    return () => {
      cancelled = true
    }
  }, [balancesHydrated, cachedBalances, assets, currentNetwork])

  // Initialize services and load global tokens
  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return

    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null

    const initializeTokenService = async () => {
      if (tokenService) {
        if (!tokenService.account.getAddress().equals(obsidionAccount.getAddress())) {
          await tokenService.setAccount(obsidionAccount)
        }
        // A prior init attempt can fail after the service was created (address
        // resolution, first load); retry ticks re-drive the load until a LIVE
        // fetch lands — cache-hydrated assets alone must not stop the retry.
        if (tokenInitRetryTick > 0 && !liveAssetsLoadedRef.current) {
          loadAssets({ bypassLoadingCheck: true, tokenService })
        }
      } else {
        // TokenService is single-asset (the consolidated assertedToken) —
        // no token name to pass. The relayer-sender registration side effect
        // is preserved via the `relayerUrl` positional arg.
        // Generation seam: a v4-canonical device constructs the v4-origin
        // TokenService (see setTokenServiceFactory).
        // TODO: pass real AttestedLedger once available in front-core
        const factory = getTokenServiceFactory()
        const newTokenService = factory
          ? await factory({
              wallet: obsidionWallet,
              account: obsidionAccount,
              relayerUrl: options?.relayerUrl,
              relayerHeaders: options?.relayerHeaders,
            })
          : await TokenService.create(
              obsidionWallet,
              obsidionAccount,
              undefined,
              undefined,
              options?.relayerUrl,
              options?.relayerHeaders,
            )
        setTokenService(newTokenService)

        let initialTokens: Token[] | undefined
        if (options?.initialTokensToLoad) {
          initialTokens = []
          for (const symbol of options.initialTokensToLoad) {
            // initialTokensToLoad carries DISPLAY symbols; map to the contract
            // identity for address resolution. The ticker is the assertedToken's
            // display symbol, not a ContractName, and superseded tickers resolve
            // here too so a caller pinned to an older one still finds the token.
            const contractName: ContractName = isWalletTokenSymbol(symbol)
              ? "assertedToken"
              : (symbol as ContractName)
            const addr = await ContractService.getInstance().getContractAddress(contractName)
            const constEntry = assetConstants[symbol as keyof AssetConstants]
            if (addr && constEntry) {
              initialTokens.push({
                address: addr.toString(),
                name: constEntry.name,
                symbol: constEntry.symbol,
                decimals: constEntry.decimals,
              })
            }
          }
        }

        loadAssets({
          bypassLoadingCheck: true,
          tokenService: newTokenService,
          tokensToUpdateBalance: initialTokens,
        })
      }
    }

    initializeTokenService()
      .then(() => {
        retryAttemptRef.current = 0
      })
      .catch((err) => {
        if (cancelled) return
        const delay = Math.min(4000 * 2 ** retryAttemptRef.current, 60_000)
        retryAttemptRef.current += 1
        logger.warn(`[useAsset] token service init failed; retrying in ${delay / 1000}s:`, err)
        retryTimer = setTimeout(() => setTokenInitRetryTick((t) => t + 1), delay)
      })

    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [obsidionWallet, tokenService, obsidionAccount, tokenInitRetryTick])

  // Background-connect the TEE signer once a `TokenService` is in place.
  //
  // Connect is OFF the asset-bootstrap critical path: `TokenService.create`
  // is called above with `teeSigner=undefined`; the signer fans in via
  // `setTeeSigner` (TokenService) and through `AssetContext` to
  // `PaylinkService` (see `usePaylink`'s effect) once the connect resolves.
  // While it loads, any signing op throws via `getTeeSigner()` with the
  // "TEE signer not wired" error, which the mobile send-flow surfaces.
  //
  // The hook is environment-agnostic: it drives whatever `teeSignerSource`
  // is injected. `load()` returns `undefined` for a benign skip and throws
  // for a real failure. `subscribe` lets a source (e.g. the oxide manifest)
  // request a reconnect; a `generation` token discards a connect superseded
  // by a newer one.
  //
  // Failure recovery cannot lean on `subscribe` alone: the oxide client only
  // ticks it when the manifest tuple CHANGES, so on a static manifest
  // (sandbox, e2e) a single transient connect failure would otherwise leave
  // the signer disconnected until app restart. A failed connect therefore
  // self-retries with backoff (4s doubling to a 60s cap), and each attempt
  // is bounded by a watchdog so a hung fetch also feeds the retry loop.
  //
  // Stale-clear: each connect clears state first, and the cleanup calls
  // `tokenService.setTeeSigner(undefined)` so a prior signer cannot linger
  // across an account / source / manifest change. In-flight signing ops
  // resolve lazily via `getTeeSigner()`, so an op mid-proving when a roll
  // lands fails at submit and the user retries — accepted (rolls are rare).
  const teeSignerSource = options?.teeSignerSource
  useEffect(() => {
    setTeeSignerState(undefined)
    if (!tokenService || !teeSignerSource) return

    let active = true
    let generation = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let retryAttempt = 0
    const connect = async () => {
      const gen = ++generation
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      // Clear first so a prior signer cannot linger across a reconnect (a
      // manifest roll fires `subscribe` → `connect` without re-running the
      // effect, so the cleanup below does not run between attempts).
      setTeeSignerState(undefined)
      tokenService.setTeeSigner(undefined)
      try {
        const signer = await withTimeout(
          teeSignerSource.load(),
          TEE_CONNECT_TIMEOUT_MS,
          "TEE signer connect",
        )
        if (!active || gen !== generation || !signer) return
        retryAttempt = 0
        // Non-secret connect log for smoke debugging (the signer's eth
        // address is public via the on-chain portal binding).
        logger.log("[useAsset] TEE signer connected", {
          ethAddress: signer.ethAddress.toString(),
          source: teeSignerSource.label,
        })
        setTeeSignerState(signer)
        tokenService.setTeeSigner(signer)
      } catch (err) {
        if (!active || gen !== generation) return
        const delay = Math.min(4000 * 2 ** retryAttempt, 60_000)
        retryAttempt += 1
        logger.warn(`[useAsset] TEE signer connect failed; retrying in ${delay / 1000}s:`, err)
        // teeSigner stays undefined until a retry lands; signing ops throw
        // via getTeeSigner(). Also ask the source to re-fetch (single-flight)
        // so the retry connects against a fresh snapshot.
        teeSignerSource.refresh?.()
        retryTimer = setTimeout(() => void connect(), delay)
      }
    }

    void connect()
    const unsubscribe = teeSignerSource.subscribe?.(() => void connect())
    return () => {
      active = false
      if (retryTimer) clearTimeout(retryTimer)
      unsubscribe?.()
      // Supported clear path on ServiceBase — drop a stale signer if the
      // service instance is reused after a config switch.
      tokenService.setTeeSigner(undefined)
    }
  }, [tokenService, teeSignerSource])

  // Keep track of all tokens
  useEffect(() => {
    const loadGlobalTokens = async () => {
      if (!tokenService) return

      // Get all registered tokens
      const allTokens = new Set<string>()

      // Get all tokens from TokenStorage
      const tokens = await TokenStorage.get().getTokens()

      // Add all tokens to the set
      tokens.forEach((token) => {
        allTokens.add(JSON.stringify(token))
      })

      const processedTokens = Array.from(allTokens).map((tokenStr) => {
        const token = JSON.parse(tokenStr)
        const constAssetParams = assetConstants[token.symbol as keyof AssetConstants]
        return {
          // Token's own decimals win, matching createAssetWithBalance so effective
          // decimals don't depend on which path built the asset. The active token's
          // persisted decimals are refreshed to the live resolver value in
          // loadAssets; an old-address record keeps its real (possibly 6-dp) scale.
          ...constAssetParams,
          ...token,
        }
      })
      setGlobalTokens(processedTokens)
    }
    loadGlobalTokens()
  }, [tokenService])

  // Auto-refresh balance after a tx terminalizes.
  //
  // Pre-async-send, the success-screen `onDone` (in usePaymentFlow)
  // was the authoritative balance-refresh trigger: confirm → sending →
  // success → user taps Done → loadAssets. Post-async-send the row is
  // handed to the activity tab the moment proving starts, so the
  // success screen never mounts on the happy path and `onDone` never
  // fires — balance staled until the next manual refresh.
  //
  // Subscribe to TransactionStorage updates, diff the set of
  // non-pending tx keys against the previous snapshot, and fire a
  // scoped wallet-token `loadAssets` whenever a new tx terminalizes (success
  // or failed). Covers both send-side and receive-side paths because
  // either writes a terminal row to TransactionStorage. Debounced so
  // race terminalizations (which write both the original and the
  // replacement leg in quick succession) collapse into a single
  // refresh.
  const seenTerminalRef = useRef<Set<string> | null>(null)
  const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!tokenService) return

    let cancelled = false

    const buildKey = (tx: Transaction) => tx.txHash || tx.queueId || String(tx.timestamp)

    const collectTerminal = (txs: Transaction[]): Set<string> => {
      const out = new Set<string>()
      for (const tx of txs) {
        if (tx.status !== "pending") out.add(buildKey(tx))
      }
      return out
    }

    const initBaseline = async () => {
      try {
        const txs = await TransactionStorage.get().getTransactions()
        if (cancelled) return
        if (seenTerminalRef.current === null) {
          seenTerminalRef.current = collectTerminal(txs)
        }
      } catch {
        // Storage read failures are non-fatal — the next event will retry.
      }
    }

    const onTransactionsUpdated = async () => {
      let txs: Transaction[]
      try {
        txs = await TransactionStorage.get().getTransactions()
      } catch {
        return
      }
      if (cancelled) return

      const current = collectTerminal(txs)

      if (seenTerminalRef.current === null) {
        seenTerminalRef.current = current
        return
      }

      let newTerminalLanded = false
      for (const key of current) {
        if (!seenTerminalRef.current.has(key)) {
          newTerminalLanded = true
          break
        }
      }
      seenTerminalRef.current = current
      if (!newTerminalLanded) return

      if (refreshDebounceRef.current) {
        clearTimeout(refreshDebounceRef.current)
      }
      refreshDebounceRef.current = setTimeout(async () => {
        if (cancelled) return
        try {
          const tokenAddr = await ContractService.getInstance().getContractAddress("assertedToken")
          if (!tokenAddr) return
          const walletAsset = assetConstants.DAI
          await loadAssets({
            bypassLoadingCheck: true,
            tokensToUpdateBalance: [
              {
                address: tokenAddr.toString(),
                symbol: walletAsset.symbol,
                decimals: walletAsset.decimals,
                name: walletAsset.name,
              },
            ],
          })
        } catch (err) {
          logger.warn("[useAsset] auto-refresh after tx terminal failed", err)
        }
      }, 500)
    }

    void initBaseline()
    globalEventEmitter.onTransactionsUpdated(onTransactionsUpdated)

    return () => {
      cancelled = true
      globalEventEmitter.offTransactionsUpdated(onTransactionsUpdated)
      if (refreshDebounceRef.current) {
        clearTimeout(refreshDebounceRef.current)
        refreshDebounceRef.current = null
      }
      seenTerminalRef.current = null
    }
  }, [tokenService])

  // Auto-refresh balance after a withdrawal advances past `submitting`.
  //
  // Withdrawals are stored in `WithdrawalStorage`, NOT `TransactionStorage`,
  // so the transactions-side subscription above never fires for them. The
  // L2 burn confirms at phase `l2_mined`; everything after `submitting`
  // means the balance-changing on-chain effect has landed (or will land
  // imminently). Fire a scoped wallet-token `loadAssets` whenever a withdrawal
  // record transitions out of `submitting` for the first time. Reuses the
  // same `refreshDebounceRef` so a withdrawal terminal landing close to a
  // token-tx terminal collapses into one refresh.
  const seenAdvancedWithdrawalsRef = useRef<Set<string> | null>(null)

  useEffect(() => {
    if (!tokenService) return

    let cancelled = false

    const buildKey = (record: WithdrawalRecord) => record.l2TxHash || record.localId

    const collectAdvanced = (records: readonly WithdrawalRecord[]): Set<string> => {
      const out = new Set<string>()
      for (const r of records) {
        if (r.phase !== "submitting") out.add(buildKey(r))
      }
      return out
    }

    const onWithdrawalsUpdated = (records: readonly WithdrawalRecord[]) => {
      if (cancelled) return

      const current = collectAdvanced(records)

      if (seenAdvancedWithdrawalsRef.current === null) {
        seenAdvancedWithdrawalsRef.current = current
        return
      }

      let newAdvancedLanded = false
      for (const key of current) {
        if (!seenAdvancedWithdrawalsRef.current.has(key)) {
          newAdvancedLanded = true
          break
        }
      }
      seenAdvancedWithdrawalsRef.current = current
      if (!newAdvancedLanded) return

      if (refreshDebounceRef.current) {
        clearTimeout(refreshDebounceRef.current)
      }
      refreshDebounceRef.current = setTimeout(async () => {
        if (cancelled) return
        try {
          const tokenAddr = await ContractService.getInstance().getContractAddress("assertedToken")
          if (!tokenAddr) return
          const walletAsset = assetConstants.DAI
          await loadAssets({
            bypassLoadingCheck: true,
            tokensToUpdateBalance: [
              {
                address: tokenAddr.toString(),
                symbol: walletAsset.symbol,
                decimals: walletAsset.decimals,
                name: walletAsset.name,
              },
            ],
          })
        } catch (err) {
          logger.warn("[useAsset] auto-refresh after withdrawal advanced failed", err)
        }
      }, 500)
    }

    // Initial baseline so existing advanced records don't trigger a spurious refresh.
    try {
      seenAdvancedWithdrawalsRef.current = collectAdvanced(WithdrawalStorage.get().list())
    } catch {
      // non-fatal; first event will set the baseline
    }

    const unsubscribe = WithdrawalStorage.get().onListChanged(onWithdrawalsUpdated)

    return () => {
      cancelled = true
      unsubscribe()
      seenAdvancedWithdrawalsRef.current = null
    }
  }, [tokenService])

  // Correct stale persisted DECIMALS for the ACTIVE token before it is read into
  // the asset set. An upgraded install can carry a pre-cutover row against the
  // current token address with 6-dp decimals (it touched staging on a 6-dp
  // build); left alone that wins in createAssetWithBalance and mis-scales
  // paylink escrow amounts by 10^12. Scoped to the active assertedToken address
  // ONLY — a symbol/name match would wrongly rewrite a legitimately different
  // old-address record. Best-effort: any failure (address unresolved, storage
  // error) is swallowed so a refresh can never block asset loading.
  //
  // Display identity is deliberately NOT repaired here. createAssetWithBalance
  // takes name/symbol/logo from the asset constant, so a row naming an older
  // token already renders correctly, and rewriting it would turn a display
  // change into a silent migration of stored records. Decimals are different:
  // they are arithmetic, not presentation, and the row's value legitimately
  // wins downstream, so a wrong one has to be corrected at the source.
  const refreshStalePersistedTokenDecimals = async () => {
    const network = currentNetwork?.type
    if (!network) return
    try {
      const activeAddress = await ContractService.getInstance().getContractAddress("assertedToken")
      if (!activeAddress) return
      const addressStr = activeAddress.toString()
      const liveDecimals = tokenDecimalsForNetwork(network)
      const persisted = (await TokenStorage.get().getTokens()).find((t) => t.address === addressStr)
      if (persisted && persisted.decimals !== liveDecimals) {
        await TokenStorage.get().addToken({ ...persisted, decimals: liveDecimals })
      }
    } catch (error) {
      logger.warn("[useAsset] persisted token-row refresh skipped:", error)
    }
  }

  const loadAssets = async (options: LoadAssetsOptions = {}) => {
    const { tokensToUpdateBalance, bypassLoadingCheck } = options

    const _tokenService = options.tokenService ?? tokenService

    if (!_tokenService || (assetsLoading && !bypassLoadingCheck)) {
      logger.log(
        "Skipping loadAssets...",
        "(!_tokenService): ",
        !_tokenService,
        "(assetsLoading && !bypassLoadingCheck): ",
        assetsLoading && !bypassLoadingCheck,
      )
      return
    }

    const { tokenService: _, ...optionsToLog } = options
    logger.log("loadAssets w/ options: ", optionsToLog)
    bypassLoadingCheckCounter += bypassLoadingCheck ? 1 : 0
    const currentBypassLoadingCheckCounter = bypassLoadingCheckCounter
    setAssetsLoading(true)

    const accountCompAddress = _tokenService.account.getCompleteAddress().toString()

    if (!(await checkIsSameAccount(await compAddrToAztecAddr(accountCompAddress)))) {
      setAssetsLoading(false)
      return
    }

    // Correct stale persisted decimals before the row is read below (and by
    // getAssets' additionalTokens) — see refreshStalePersistedTokenDecimals.
    await refreshStalePersistedTokenDecimals()

    // Get all tokens, not just current account tokens
    const tokensToLoad = tokensToUpdateBalance ?? (await TokenStorage.get().getTokens())

    if (tokensToLoad.length === 0) {
      setAssets([])
      setAssetsLoading(false)
      return
    }

    await getAssets(tokensToLoad, accountCompAddress, _tokenService)

    // if there is another call overriding current call, return w/o setting assetsLoading to false
    if (currentBypassLoadingCheckCounter < bypassLoadingCheckCounter) return

    setAssetsLoading(false)

    // if this call is last call happening atm, reset bypassLoadingCheckCounter
    if (currentBypassLoadingCheckCounter === bypassLoadingCheckCounter) {
      bypassLoadingCheckCounter = 0
    }
  }

  const getAssets = async (
    tokens: Token[],
    accountCompAddress: string,
    tokenService: TokenService | null,
  ) => {
    try {
      if (!tokenService) {
        setAssetsLoading(false)
        return
      }

      // Single-token: fetch balance for the service's token (private only)
      let balances: { [key: string]: bigint } = {}
      const balance = await tokenService.getBalance(tokenService.account)
      if (tokenService.tokenAddress) {
        balances = { [tokenService.tokenAddress.toString()]: balance }
      }

      if (!(await checkIsSameAccount(await compAddrToAztecAddr(accountCompAddress)))) return

      for (const [token, tokenBalance] of Object.entries(balances)) {
        await BalanceStorage.get().updateBalance(
          balanceScope(accountCompAddress),
          token,
          tokenBalance,
        )
      }

      // Persist the fetched token's row so cold-start cache hydration has a
      // token list to read (web otherwise never populates TokenStorage).
      const storedTokens = await TokenStorage.get().getTokens()
      for (const token of tokens) {
        if (
          balances[token.address] !== undefined &&
          !storedTokens.some((t) => t.address === token.address)
        ) {
          await TokenStorage.get().addToken(token)
        }
      }

      // 1. Combine current tokens with additional tokens from storage (avoiding duplicates)
      const additionalTokens = (await TokenStorage.get().getTokens()).filter(
        (token) => !new Set(tokens.map((token) => token.address)).has(token.address),
      )

      const combinedTokens = [...tokens, ...additionalTokens]

      // 3. Map all tokens to assets and filter out those with 0 balance
      const assetsWithBalances = combinedTokens
        .map((token, index) => {
          const isBalanceFetched = index < tokens.length
          return createAssetWithBalance(token, isBalanceFetched, balances)
        })
        .filter((asset) => asset.balance > 0)
        .sort((a, b) => a.symbol.localeCompare(b.symbol))

      if (
        tokenService && // if tokenService is null, no need to check if same account
        !(await checkIsSameAccount(await compAddrToAztecAddr(accountCompAddress)))
      )
        return

      // 4. Set assets — a live fetch always overwrites (the cache-fill effect
      // above is the only fill-only writer).
      setAssets(assetsWithBalances)
      liveAssetsLoadedRef.current = true
      setLiveAssetsLoaded(true)
    } catch (error: any) {
      logger.error("Error loading assets:", error)
      // Keep the last known assets: fabricating an empty list here would read
      // as a genuine $0 balance downstream (send gating, Home balance).
      setAssetsLoading(false)
    }
  }

  // Helper function to create asset from token
  const createAssetWithBalance = (
    token: Token,
    isBalanceFetched: boolean,
    balances: { [key: string]: bigint },
  ) => {
    const constAssetParams = matchTokenToAssetConstant(token)

    // search for token in balances
    const tokenBalance = balances[token.address]
    logger.log("tokenBalance: ", tokenBalance)
    // search for token in assets
    const existingAsset = assets?.find((asset) => asset.address === token.address)

    // Default fallback from existing asset or 0
    const defaultBalance = existingAsset?.balance ?? 0
    const balanceAtomic =
      isBalanceFetched && tokenBalance !== undefined
        ? tokenBalance
        : existingAsset?.balanceAtomic ?? 0n

    // A token's own decimals win over the network-derived constants, so each
    // token renders at its real scale. The active token's persisted decimals are
    // refreshed to the live resolver value in loadAssets (see
    // refreshStalePersistedTokenDecimals) before this runs, so an upgraded install's
    // stale 6-dp row can't shadow the 18-dp source here.
    const decimals = token.decimals ?? constAssetParams?.decimals ?? 0
    const rawBalance =
      isBalanceFetched && tokenBalance !== undefined ? Number(tokenBalance) : defaultBalance
    const balance = decimals > 0 ? rawBalance / 10 ** decimals : rawBalance

    logger.log("balance: ", balance)

    return {
      ...constAssetParams,
      ...token,
      // Display identity comes from the constant, never from the row. A row
      // written under an older token name would otherwise keep that name — and
      // its logo — on screen. Address, decimals and balances stay the row's:
      // they identify and scale it, and the spread order above is what lets a
      // token's own decimals win.
      name: constAssetParams.name,
      symbol: constAssetParams.symbol,
      logo: constAssetParams.logo,
      balance,
      balanceAtomic,
      publicBalance: 0,
      privateBalance: balance,
    }
  }

  // Helper function to match tokens to asset constants by symbol and name
  const matchTokenToAssetConstant = (token: Token) => {
    // 1. First try direct symbol match (case-sensitive)
    let assetConstant = assetConstants[token.symbol as keyof AssetConstants]

    if (assetConstant) return assetConstant

    // 2. Try case-insensitive symbol match
    const symbolUpper = token.symbol.toUpperCase()
    for (const key in assetConstants) {
      if (key.toUpperCase() === symbolUpper) {
        return assetConstants[key as keyof AssetConstants]
      }
    }

    // 3. Default to unknown if no matches found
    return assetConstants.ANY
  }

  const checkIsSameAccount = async (accountAddressFromState: AztecAddress) => {
    if (!accountAddressFromState) return false
    const currentAccount = await AccountStorage.get().getAccount()
    if (!currentAccount) {
      logger.log("No current account found in checkIsSameAccount: ", currentAccount)
      return false
    }

    const addressFromStorage = await compAddrToAztecAddr(currentAccount.completeAddress)
    const isSameAccount = accountAddressFromState.equals(addressFromStorage)

    if (!isSameAccount) {
      logger.log(
        "Not the same account. state:",
        accountAddressFromState.toString().slice(0, 6) +
          " vs storage: " +
          addressFromStorage.toString().slice(0, 6),
      )
    }
    return isSameAccount
  }

  // Refresh balances when an incoming XMTP-driven transfer is written into
  // the local store. `incomingTransfer` fires from
  // `TransactionStore.addIncomingTokenTransaction` after the lock-protected
  // write, by which point the recipient's PXE has already ingested the
  // spendable note (via the verifier adapter's `offchain_receive` simulate
  // + `registerSender` setup). Without this subscription, the home/asset
  // balance stays at whatever the last `loadAssets` call cached, and the
  // user has to pull-to-refresh or restart to see the new amount.
  //
  // Routed through a ref because `loadAssets` is re-created on every render
  // (it's a plain function, not memoised). Without the ref, the effect
  // would re-subscribe on every render and the off-listener cleanup would
  // remove the wrong handler.
  const loadAssetsRef = useRef(loadAssets)
  useEffect(() => {
    loadAssetsRef.current = loadAssets
  })
  useEffect(() => {
    if (!tokenService) return
    const handler = () => {
      // Pass the token the receive landed in explicitly — matches the
      // cold-start path (`initialTokens`) and avoids the empty-TokenStorage
      // case on sandbox/dev where `loadAssets` falls back to
      // `TokenStorage.get().getTokens()` (empty because the asset list is
      // wired from `initialTokensToLoad`), produces `tokensToLoad.length === 0`,
      // and clobbers `assets` to `[]`.
      const symbol = WALLET_TOKEN_SYMBOL
      const constEntry = assetConstants[symbol as keyof AssetConstants]
      const tokenAddress = tokenService.tokenAddress?.toString()
      const tokensToUpdateBalance =
        tokenAddress && constEntry
          ? [
              {
                address: tokenAddress,
                name: constEntry.name,
                symbol: constEntry.symbol,
                decimals: constEntry.decimals,
              },
            ]
          : undefined
      void loadAssetsRef.current({
        bypassLoadingCheck: true,
        tokensToUpdateBalance,
      })
    }
    globalEventEmitter.onIncomingTransfer(handler)
    logger.log("onIncomingTransfer registered")
    return () => {
      globalEventEmitter.offIncomingTransfer(handler)
    }
  }, [tokenService])

  return {
    // services
    tokenService,
    /** The live token contract address, or null before it resolves. */
    activeTokenAddress,
    /**
     * Connected TEE signer or `undefined` while loading / on connect
     * failure. Consumers that need to drive TEE-signed flows from a
     * separately-constructed service (e.g. `PaylinkService` in
     * `usePaylink`) should subscribe to this via `useAssetContext()` and
     * call `service.setTeeSigner(teeSigner)` reactively — passing
     * `undefined` clears any stale signer when the underlying config
     * changes (network / account / portal switch).
     */
    teeSigner,

    // assets
    assets,
    setAssets,
    loadAssets,
    assetsLoading,
    /** True once an on-chain fetch succeeded this session; false while assets
     *  hold only cache-hydrated values. Balance-gated UI keys off this. */
    liveAssetsLoaded,
    globalTokens,
  }
}

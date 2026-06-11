import { useEffect, useRef, useState } from "react"
import { createPublicClient, fallback, http, type Chain, type Hex } from "viem"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  AccountStorage,
  BalanceStorage,
  TokenPriceStorage,
  TokenStorage,
  TransactionStorage,
  WithdrawalStorage,
  type WithdrawalRecord,
  globalEventEmitter,
} from "src/core"
import {
  TokenService,
  Token,
  ContractService,
  ContractName,
  loadTeeSigner,
  type TeeSigner,
  type OxideEnvTuple,
} from "@obsidion/sdk"
import { Asset, Transaction } from "src/types"
import { useAccountContext, useAztecContext } from "src/contexts"
import { compAddrToAztecAddr, ASSET_CONSTANTS } from "src/utils"

export type LoadAssetsOptions = {
  onlyLocal?: boolean
  skipLocal?: boolean
  tokensToUpdateBalance?: Token[]
  bypassLoadingCheck?: boolean
  tokenService?: TokenService
}

let bypassLoadingCheckCounter = 0

export type UseAssetOptions = {
  initialTokensToLoad?: string[]
  /** Bridge-relayer URL for fetching the relayer's L2 sender address */
  relayerUrl?: string
  /** Extra headers sent on every relayer request (e.g. dev tier's edge shared-secret). */
  relayerHeaders?: Record<string, string>
  /** L1 JSON-RPC URL for the chain the TEE binding lives on. Required
   *  together with `l1Chain` for the TEE signer connect. The enclave URL is
   *  no longer an option: it flows from the oxide env-registry tuple via
   *  `ContractService.getOxideClient()` — when the active environment has no
   *  manifest (sandbox) or no tuple is available, the connect is skipped. */
  l1RpcUrl?: string
  /** Viem `Chain` definition for the L1. Required together with
   *  `l1RpcUrl`. **Must be a stable reference**
   *  (module-level constant or memoised) — the connect effect depends
   *  on `l1Chain.id` for refire decisions, but `createPublicClient`
   *  needs the full object, so a per-render new reference would still
   *  flow through. */
  l1Chain?: Chain
}

export const useAsset = (options?: UseAssetOptions) => {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [teeSigner, setTeeSignerState] = useState<TeeSigner | undefined>(undefined)
  const [globalTokens, setGlobalTokens] = useState<Token[]>([])

  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [assetsLoading, setAssetsLoading] = useState(false)

  // Initialize services and load global tokens
  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return

    const initializeTokenService = async () => {
      if (tokenService) {
        if (!tokenService.account.getAddress().equals(obsidionAccount.getAddress())) {
          await tokenService.setAccount(obsidionAccount)
        }
      } else {
        // TokenService now owns the merged surface (transfer + exitToL1Private
        // + deployBridge + getTokenContract); the relayer-sender registration
        // side effect previously on `TokenBridgeService.create` is preserved
        // by passing `options?.relayerUrl` as the 6th positional arg.
        // TODO: pass real AttestedLedger once available in front-core
        const newTokenService = await TokenService.create(
          obsidionWallet,
          obsidionAccount,
          "assertedToken",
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
            // identity for address resolution ("USDC" is the assertedToken's
            // display symbol, not a ContractName).
            const contractName: ContractName =
              symbol === "USDC" ? "assertedToken" : (symbol as ContractName)
            const addr = await ContractService.getInstance().getContractAddress(contractName)
            const constEntry = ASSET_CONSTANTS[symbol as keyof typeof ASSET_CONSTANTS]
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
          skipLocal: true,
          bypassLoadingCheck: true,
          tokenService: newTokenService,
          tokensToUpdateBalance: initialTokens,
        })
      }
    }

    initializeTokenService()
  }, [obsidionWallet, tokenService, obsidionAccount])

  // Oxide env-registry tuple — the source of the enclave URL + portal pair.
  // Held in React state and updated via the client's subscription so the
  // TEE-connect effect below refires exactly when a new tuple is APPLIED
  // (the client guarantees stable reference identity between applied
  // changes, and `null` while no tuple exists — failed refetches never
  // churn these deps). Gated on `tokenService`: ContractService.getInstance()
  // throws before the provider constructs the singleton, and tokenService
  // existing implies it has.
  const [oxideTuple, setOxideTuple] = useState<OxideEnvTuple | null>(null)
  useEffect(() => {
    if (!tokenService) return
    let client
    try {
      client = ContractService.getInstance().getOxideClient()
    } catch {
      return
    }
    if (!client) return // no manifest for this environment (sandbox)
    setOxideTuple(client.getCurrentTuple())
    return client.subscribe((tuple: OxideEnvTuple) => setOxideTuple(tuple))
  }, [tokenService])

  // Background-connect the TEE signer once a `TokenService` is in place.
  //
  // Connect is OFF the asset-bootstrap critical path: `TokenService.create`
  // is called above with `teeSigner=undefined` regardless of the options;
  // the signer fans in via `setTeeSigner` (TokenService) and through
  // `AssetContext` to `PaylinkService` (see `usePaylink`'s effect) once
  // the connect resolves. While the signer is loading, any signing op
  // throws via `getTeeSigner()` with the existing "TEE signer not wired"
  // error, which the mobile send-flow surfaces as a payment failure.
  //
  // Stale-clear: the effect resets state to `undefined` BEFORE firing
  // the new connect, and the cleanup function calls
  // `tokenService.setTeeSigner(undefined)` so a prior signer cannot
  // linger across a network / account / tuple change. Honest in-flight
  // semantics: signing ops resolve the signer lazily via `getTeeSigner()`,
  // so an operation mid-proving when a tuple roll lands will fail at
  // submit with the existing "TEE signer not wired" surface and the user
  // retries after reconnect — accepted (rolls are rare; no
  // capture-at-start machinery).
  //
  // ATOMICITY: `portal` and `enclaveUrl` are destructured from the SAME
  // tuple snapshot — never mix a fresh enclave URL with a stale portal
  // (attestation verifies the enclave against the on-chain portal binding).
  const l1RpcUrl = options?.l1RpcUrl
  const l1Chain = options?.l1Chain
  // Depend on `l1Chain.id` (a primitive) rather than the full `l1Chain`
  // object reference. Callers who pass an inline object literal would
  // otherwise spam-refire the effect; depending on the id keeps semantics
  // correct (we only read `l1Chain.id` inside the connect log) while
  // tolerating reference instability.
  const l1ChainId = l1Chain?.id
  useEffect(() => {
    setTeeSignerState(undefined)
    if (!oxideTuple || !l1RpcUrl || !l1Chain || !tokenService) return
    let cancelled = false
    ;(async () => {
      try {
        const { portal, enclaveUrl } = oxideTuple
        // Defend against a malformed portal. The client validates the
        // manifest, but if the value were ever empty the cast would
        // otherwise pass straight into TEEPortalContract and fail far
        // from here with an opaque viem message.
        if (!/^0x[0-9a-fA-F]{40}$/.test(portal)) {
          console.warn(
            "[useAsset] TEE signer connect skipped: portal address missing or malformed",
            { portal },
          )
          return
        }
        const portalAddress = portal as Hex
        // `@aztec/ethereum`'s `ViemClient` requires
        // `FallbackTransport<HttpTransport[]>` — wrap the single http
        // transport in `fallback([...])` so the type matches what
        // `loadTeeSigner` (and `TEEPortalContract` underneath) expects.
        // We pass an http `timeout` to bound the L1 read calls
        // (`portal.getTeeBinding`, `portal.isPcr0Approved`) that
        // `RemoteTeeSigner.connect()` makes outside its own AbortController
        // scope. Without this, those reads can hang on a slow L1 RPC even
        // though the attestation fetch is timed out at 10s.
        //
        // The `as unknown as ViemClient` cast papers over a readonly-vs-
        // mutable tuple mismatch between the viem copy in front-core and
        // the aztec-vendored viem copy the SDK uses — runtime types are
        // compatible; this is purely a TS visibility issue across
        // node_modules instances. Using `unknown` over `any` keeps the
        // declared parameter shape on `loadTeeSigner` checkable.
        const viemClient = createPublicClient({
          chain: l1Chain,
          transport: fallback([http(l1RpcUrl, { timeout: 10_000 })]),
        }) as unknown as Parameters<typeof loadTeeSigner>[2]
        const signer = await loadTeeSigner(enclaveUrl, portalAddress, viemClient)
        if (cancelled) return
        // Single positive log with non-secret metadata for smoke debugging
        // (the enclave's eth address is on-chain via the portal binding,
        // so it is not secret; portalAddress and chainId are public).
        console.log("[useAsset] TEE signer connected", {
          ethAddress: signer.ethAddress.toString(),
          portalAddress,
          chainId: l1ChainId,
        })
        setTeeSignerState(signer)
        tokenService.setTeeSigner(signer)
      } catch (err) {
        if (cancelled) return
        console.warn("[useAsset] TEE signer connect failed:", err)
        // teeSigner stays undefined (already cleared at effect start).
        // Subsequent signing-op calls will throw via getTeeSigner(); the
        // send-flow error surface catches that.
        //
        // Refresh-on-failure: the enclave may have rolled. Ask the client
        // for ONE manifest re-fetch (single-flight; no retry loop here) —
        // if the tuple changed, the subscription above refires this effect
        // with the new snapshot; if not, state stays degraded until the
        // next trigger (foreground / another failure).
        try {
          void ContractService.getInstance().getOxideClient()?.refresh()
        } catch {
          // getInstance can throw in teardown races; degraded state stands.
        }
      }
    })()
    return () => {
      cancelled = true
      // Clear the previous service's signer so a stale signer cannot
      // linger if the service instance is reused after a config switch.
      // `setTeeSigner(undefined)` is the supported clear path on ServiceBase.
      tokenService?.setTeeSigner(undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- l1Chain is
    // intentionally excluded; depending on the primitive `l1ChainId`
    // avoids spurious refires from non-module-constant chain objects.
  }, [oxideTuple, l1RpcUrl, l1ChainId, tokenService])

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
        const constAssetParams = ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS]
        return {
          ...token,
          ...constAssetParams,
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
  // scoped USDC `loadAssets` whenever a new tx terminalizes (success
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

    const buildKey = (tx: Transaction) =>
      tx.txHash || tx.queueId || String(tx.timestamp)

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
          const usdcAddr = await ContractService.getInstance().getContractAddress("assertedToken")
          if (!usdcAddr) return
          const usdc = ASSET_CONSTANTS.USDC
          await loadAssets({
            bypassLoadingCheck: true,
            tokensToUpdateBalance: [
              {
                address: usdcAddr.toString(),
                symbol: usdc.symbol,
                decimals: usdc.decimals,
                name: usdc.name,
              },
            ],
          })
        } catch (err) {
          console.warn("[useAsset] auto-refresh after tx terminal failed", err)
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
  // imminently). Fire a scoped USDC `loadAssets` whenever a withdrawal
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
          const usdcAddr = await ContractService.getInstance().getContractAddress("assertedToken")
          if (!usdcAddr) return
          const usdc = ASSET_CONSTANTS.USDC
          await loadAssets({
            bypassLoadingCheck: true,
            tokensToUpdateBalance: [
              {
                address: usdcAddr.toString(),
                symbol: usdc.symbol,
                decimals: usdc.decimals,
                name: usdc.name,
              },
            ],
          })
        } catch (err) {
          console.warn("[useAsset] auto-refresh after withdrawal advanced failed", err)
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

  const loadAssets = async (options: LoadAssetsOptions = {}) => {
    let { onlyLocal, skipLocal, tokensToUpdateBalance, bypassLoadingCheck } = options

    const _tokenService = options.tokenService ?? tokenService

    if ((!_tokenService && !onlyLocal) || (assetsLoading && !bypassLoadingCheck)) {
      console.log(
        "Skipping loadAssets...",
        "((!_tokenService && !onlyLocal): ",
        !_tokenService && !onlyLocal,
        "(assetsLoading && !bypassLoadingCheck): ",
        assetsLoading && !bypassLoadingCheck,
      )
      return
    }

    const { tokenService: _, ...optionsToLog } = options
    console.log("loadAssets w/ options: ", optionsToLog)
    bypassLoadingCheckCounter += bypassLoadingCheck ? 1 : 0
    const currentBypassLoadingCheckCounter = bypassLoadingCheckCounter
    setAssetsLoading(true)

    let accountCompAddress

    if (_tokenService) {
      accountCompAddress = _tokenService.account.getCompleteAddress().toString()
    } else if (!_tokenService && onlyLocal) {
      const accountFromStorage = await AccountStorage.get().getAccount()
      if (!accountFromStorage) {
        setAssetsLoading(false)
        return
      }
      accountCompAddress = accountFromStorage.completeAddress
    } else {
      return
    }

    if (_tokenService && !(await checkIsSameAccount(await compAddrToAztecAddr(accountCompAddress))))
      return

    // Get all tokens, not just current account tokens
    const tokensToLoad = tokensToUpdateBalance ?? (await TokenStorage.get().getTokens())

    if (tokensToLoad.length === 0) {
      setAssets([])
      setAssetsLoading(false)
      return
    }

    if (skipLocal && !onlyLocal) {
      await getAssets(tokensToLoad, false, accountCompAddress, _tokenService)
    } else if (!skipLocal && onlyLocal) {
      getAssets(tokensToLoad, true, accountCompAddress, _tokenService)
    } else if (!skipLocal && !onlyLocal) {
      getAssets(tokensToLoad, !skipLocal, accountCompAddress, _tokenService)
      await getAssets(tokensToLoad, false, accountCompAddress, _tokenService)
    }

    // if there is another call overriding current call, return w/o setting assetsLoading to false
    if (currentBypassLoadingCheckCounter < bypassLoadingCheckCounter) return

    // loadAsset w/ onlyLocal always comes w/ subsequent loadAssets for on-chain balance fetching. no need to set assetsLoading to false
    if (onlyLocal) return

    setAssetsLoading(false)

    // if this call is last call happening atm, reset bypassLoadingCheckCounter
    if (currentBypassLoadingCheckCounter === bypassLoadingCheckCounter) {
      bypassLoadingCheckCounter = 0
    }
  }

  const getAssets = async (
    tokens: Token[],
    isLocal = false,
    accountCompAddress: string,
    tokenService: TokenService | null,
  ) => {
    const getAssetsStart = Date.now()
    try {
      let balances: { [key: string]: bigint } | undefined = {}
      if (isLocal) {
        tokens.forEach(async (token) => {
          const balance = await BalanceStorage.get().getBalance(token.address)
          if (balances && balance !== undefined) {
            balances[token.address] = balance
          }
        })

        // if no balances, likely meaning its aborted, so set assetsLoading to false
        if (!balances) {
          setAssetsLoading(false)
          return
        }
      } else {
        if (!tokenService) {
          setAssetsLoading(false)
          return
        }

        // Single-token: fetch balance for the service's token (private only)
        const balance = await tokenService.getBalance(tokenService.account)
        if (tokenService.tokenAddress) {
          balances = { [tokenService.tokenAddress.toString()]: balance }
        }

        if (balances === undefined) {
          setAssetsLoading(false)
          return
        }

        if (
          tokenService &&
          !(await checkIsSameAccount(await compAddrToAztecAddr(accountCompAddress)))
        )
          return

        for (const [token, balance] of Object.entries(balances)) {
          await BalanceStorage.get().updateBalance(token, balance as bigint)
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

      // 4. Set assets
      setAssets(assetsWithBalances)
    } catch (error: any) {
      console.error("Error loading assets:", error)
      setAssets([])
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
    console.log("tokenBalance: ", tokenBalance)
    // search for token in assets
    const existingAsset = assets?.find((asset) => asset.address === token.address)

    // Default fallback from existing asset or 0
    const defaultBalance = existingAsset?.balance ?? 0

    const decimals = token.decimals ?? constAssetParams?.decimals ?? 0
    const rawBalance =
      isBalanceFetched && tokenBalance !== undefined ? Number(tokenBalance) : defaultBalance
    const balance = decimals > 0 ? rawBalance / 10 ** decimals : rawBalance

    console.log("balance: ", balance)

    return {
      ...constAssetParams,
      ...token,
      balance,
      publicBalance: 0,
      privateBalance: balance,
    }
  }

  // Helper function to match tokens to asset constants by symbol and name
  const matchTokenToAssetConstant = (token: Token) => {
    // 1. First try direct symbol match (case-sensitive)
    let assetConstant = ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS]

    if (assetConstant) return assetConstant

    // 2. Try case-insensitive symbol match
    const symbolUpper = token.symbol.toUpperCase()
    for (const key in ASSET_CONSTANTS) {
      if (key.toUpperCase() === symbolUpper) {
        return ASSET_CONSTANTS[key as keyof typeof ASSET_CONSTANTS]
      }
    }

    // 3. Try matching by name for the USDC asset
    const nameLower = token.name.toLowerCase()
    if (nameLower.includes("usdc") || nameLower.includes("usd coin")) {
      return ASSET_CONSTANTS.USDC
    }

    // 4. Default to unknown if no matches found
    return ASSET_CONSTANTS.ANY
  }

  const checkIsSameAccount = async (accountAddressFromState: AztecAddress) => {
    if (!accountAddressFromState) return false
    const currentAccount = await AccountStorage.get().getAccount()
    if (!currentAccount) {
      console.log("No current account found in checkIsSameAccount: ", currentAccount)
      return false
    }

    const addressFromStorage = await compAddrToAztecAddr(currentAccount.completeAddress)
    const isSameAccount = accountAddressFromState.equals(addressFromStorage)

    if (!isSameAccount) {
      console.log(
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
      const symbol = "USDC"
      const constEntry = ASSET_CONSTANTS[symbol as keyof typeof ASSET_CONSTANTS]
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
    console.log("onIncomingTransfer registered")
    return () => {
      globalEventEmitter.offIncomingTransfer(handler)
    }
  }, [tokenService])

  return {
    // services
    tokenService,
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
    globalTokens,
  }
}

import { useEffect, useRef, useState } from "react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  AccountStorage,
  BalanceStorage,
  TokenPriceStorage,
  TokenStorage,
  NetworkStorage,
  TransactionStorage,
  WithdrawalStorage,
  type WithdrawalRecord,
  globalEventEmitter,
} from "src/core"
import { globalEventEmitter } from "src/core/services/GlobalEventEmitter"
import {
  TokenService,
  TokenBridgeService,
  SenderDiscoveryService,
  Token,
  ContractService,
  ContractName,
} from "@obsidion/sdk"
import { Asset, Transaction } from "src/types"
import { useAccountContext, useAztecContext } from "src/contexts"
import { compAddrToAztecAddr, ASSET_CONSTANTS, faucetAssets } from "src/utils"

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
  /** Sender discovery service URL for polling incoming transfer announcements */
  senderDiscoveryUrl?: string
}

export const useAsset = (options?: UseAssetOptions) => {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [bridgeService, setBridgeService] = useState<TokenBridgeService | null>(null)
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
        // TODO: pass real AttestedLedger once available in front-core
        const newTokenService = await TokenService.create(obsidionWallet, obsidionAccount, "USDC")
        setTokenService(newTokenService)

        const newBridgeService = await TokenBridgeService.create(
          obsidionWallet,
          obsidionAccount,
          newTokenService,
          options?.relayerUrl,
        )
        setBridgeService(newBridgeService)

        let initialTokens: Token[] | undefined
        if (options?.initialTokensToLoad) {
          initialTokens = []
          for (const symbol of options.initialTokensToLoad) {
            const addr = await ContractService.getInstance().getContractAddress(
              symbol as ContractName,
            )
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

  // Sender discovery polling — register new senders with PXE so their notes are discoverable
  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !options?.senderDiscoveryUrl) return

    let senderDiscovery: SenderDiscoveryService | null = null
    let cancelled = false

    const start = async () => {
      const secretKey = await getSecretKey()
      if (cancelled) return

      senderDiscovery = new SenderDiscoveryService(
        obsidionWallet.pxe,
        obsidionAccount.getAddress().toString(),
        options!.senderDiscoveryUrl!,
        secretKey,
      )
      senderDiscovery.startPolling()
    }
    start()

    return () => {
      cancelled = true
      senderDiscovery?.stopPolling()
    }
  }, [obsidionWallet, obsidionAccount, options?.senderDiscoveryUrl])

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
          const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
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
          const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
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
    let tokensToLoad = tokensToUpdateBalance ?? (await TokenStorage.get().getTokens())

    // if testnet, push faucet assets to tokens (avoiding duplicates)
    if (await NetworkStorage.get().isProd()) {
      tokensToLoad = await addFaucetAssetsOnTestnet(
        tokensToLoad,
        tokensToUpdateBalance !== undefined && tokensToUpdateBalance.length > 0,
      )
    }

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

    // 3. Try matching by name for common tokens (more reliable for some tokens)
    const nameLower = token.name.toLowerCase()
    if (nameLower.includes("weth")) {
      return ASSET_CONSTANTS.WETH
    } else if (nameLower.includes("dai")) {
      return ASSET_CONSTANTS.DAI
    } else if (nameLower.includes("usdc")) {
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

  const addFaucetAssetsOnTestnet = async (
    allTokens: Token[],
    isTokensToUpdateBalance: boolean,
  ): Promise<Token[]> => {
    // Get existing symbols to avoid duplicates
    const existingSymbols = new Set(allTokens.map((token) => token.symbol.toLowerCase()))

    // Filter out faucet assets that already exist
    const newFaucetAssets = faucetAssets.filter(
      (asset) => !existingSymbols.has(asset.symbol.toLowerCase()),
    )

    for (const asset of newFaucetAssets) {
      // What if new non default asset is added?
      const address = await ContractService.getInstance().getContractAddress(
        asset.symbol as ContractName,
      )

      if (!address) {
        console.log("No address found for the asset")
        continue
      }

      const token = {
        address: address.toString(),
        name: asset.name,
        symbol: asset.symbol,
        decimals: asset.decimals,
      }

      // looks duplicate ofTokenStorage.addToken in getFaucet
      // but this is needed for balance loading after importing account
      // ( supposin prev token local storage is gone )
      await TokenStorage.get().addToken(token)

      if (!isTokensToUpdateBalance) {
        allTokens.push(token)
      }
    }

    return allTokens
  }

  // Refresh balances when an incoming XMTP-driven transfer is written into
  // the local store. `receiveWritten` fires from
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
      // `TokenStorage.get().getTokens()` (empty because
      // `addFaucetAssetsOnTestnet` only runs under `isProd()`), produces
      // `tokensToLoad.length === 0`, and clobbers `assets` to `[]`.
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
    globalEventEmitter.onReceiveWritten(handler)
    console.log("onReceiveWritten registered")
    return () => {
      globalEventEmitter.offReceiveWritten(handler)
    }
  }, [tokenService])

  return {
    // services
    tokenService,
    bridgeService,

    // assets
    assets,
    setAssets,
    loadAssets,
    assetsLoading,
    globalTokens,
  }
}

import { useEffect, useState, useRef } from "react"
import { AccountStorage, AccountTokenService, ASSET_CONSTANTS, TokenService } from "src/backend"
import { useTokenAction } from "./useTokenAction"
import { Asset, Balances, Token } from "src/types"
import { useAccountContext, useNetworkContext } from "src/contexts"

export const useAsset = () => {
  const { pxe } = useNetworkContext()
  const { kernelAccount } = useAccountContext()

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [accountTokenService, setAccountTokenService] = useState<AccountTokenService | null>(null)
  const [globalTokens, setGlobalTokens] = useState<Token[]>([])

  const useTokenActionHook = useTokenAction(tokenService!)

  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(() => {
    if (typeof window === "undefined") return undefined
    const storedAsset = localStorage.getItem("obsidion_selected_asset")
    return storedAsset ? JSON.parse(storedAsset) : undefined
  })
  const [assetsLoading, setAssetsLoading] = useState(false)

  const abortControllerRef = useRef<AbortController | null>(null)

  const checkIsSameAccount = (accountCompleteAddress: string | undefined) => {
    if (!accountCompleteAddress) return false
    const currentAccount = AccountStorage.getCurrentAccount()
    return currentAccount?.completeAddress === accountCompleteAddress
  }

  const saveSelectedAsset = (asset: Asset | undefined) => {
    if (typeof window === "undefined") return
    if (asset) {
      setSelectedAsset(asset)
      localStorage.setItem("obsidion_selected_asset", JSON.stringify(asset))
    } else {
      setSelectedAsset(undefined)
      localStorage.removeItem("obsidion_selected_asset")
    }
  }

  // Initialize services and load global tokens
  useEffect(() => {
    if (!pxe || !kernelAccount) return

    const _accountTokenService = new AccountTokenService(pxe, kernelAccount)
    const _tokenService = _accountTokenService.getTokenService()

    setAccountTokenService(_accountTokenService)
    setTokenService(_tokenService)
  }, [pxe, kernelAccount])

  // Keep track of all tokens across accounts
  useEffect(() => {
    if (!accountTokenService || !tokenService) return

    const allAccounts = AccountStorage.getAccounts() || []
    const allTokens = new Set<string>()

    // Store original index
    const originalIndex = AccountStorage.getCurrentIndex()

    // First collect all tokens from all accounts
    allAccounts.forEach((account) => {
      account.tokens.forEach((tokenAddress) => {
        const token = tokenService.getTokens().find((t) => t.address === tokenAddress)
        if (token) {
          // Add token info to global token service if not already present
          tokenService.addToken({
            address: token.address,
            name: token.name,
            symbol: token.symbol,
            decimals: token.decimals,
          })
          allTokens.add(JSON.stringify(token))
        }
      })
    })

    // Restore original index
    if (originalIndex !== undefined) {
      AccountStorage.setCurrentIndex(originalIndex)
    }

    const tokens = Array.from(allTokens).map((tokenStr) => {
      const token = JSON.parse(tokenStr)
      const constAssetParams = ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS]
      return {
        ...token,
        ...constAssetParams,
      }
    })
    setGlobalTokens(tokens)
  }, [accountTokenService, tokenService])

  const getAssets = async (
    tokens: Token[],
    accountCompleteAddress: string | undefined,
    isLocal: boolean = false,
  ) => {
    if (!accountTokenService || !tokenService) {
      console.log("No accountTokenService found in getAssets")
      return
    }

    // Create new abort controller
    abortControllerRef.current = new AbortController()
    const signal = abortControllerRef.current.signal

    try {
      // Check if operation was aborted
      if (signal.aborted) {
        console.log("Asset loading aborted in getAssets")
        setAssetsLoading(false)
        return
      }

      let balances: Balances | undefined = {}
      if (isLocal) {
        balances = await accountTokenService.getAccountBalancesFromLocalStorage()
      } else {
        balances = await accountTokenService.getAccountBalances(signal)
      }

      // if no balances, likely meaning its aborted, so set assetsLoading to false
      if (!balances) {
        console.log("No balances found in getAssets")
        setAssetsLoading(false)
        return
      }

      // Map through current account's tokens and get their balances
      const updatedAssets = tokens.map((token) => {
        let constAssetParams = ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS]

        if (!constAssetParams) {
          constAssetParams = ASSET_CONSTANTS.ANY
        }

        const tokenBalances = balances[token.address] ?? {
          privateBalance: 0,
          publicBalance: 0,
        }
        return {
          ...constAssetParams,
          ...token,
          balance: tokenBalances.privateBalance + tokenBalances.publicBalance,
          publicBalance: tokenBalances.publicBalance,
          privateBalance: tokenBalances.privateBalance,
        }
      })

      console.log("Updated assets:", updatedAssets)

      // Single account check at the start
      if (!checkIsSameAccount(accountCompleteAddress)) {
        console.log(
          "Not the same account. accountCompleteAddress:",
          accountCompleteAddress?.slice(10),
        )
        setAssetsLoading(false)
        return
      }

      setAssets(updatedAssets)

      const storedAsset = localStorage.getItem("obsidion_selected_asset")
      if (storedAsset) {
        const storedAssetObj = JSON.parse(storedAsset)
        const _selectedAsset = updatedAssets.find(
          (asset) => asset.address === storedAssetObj.address,
        )

        if (_selectedAsset) {
          saveSelectedAsset(_selectedAsset)
        }
      }
    } catch (error: any) {
      if (error.name === "AbortError") {
        console.log("Asset loading aborted")
        return
      }
      console.error("Error loading assets:", error)
      setAssets([])
    }
  }

  const loadAssets = async (skipLocal: boolean = false) => {
    console.log("loadAssets...")
    if (!accountTokenService) return
    setAssetsLoading(true)
    const accountCompleteAddress = AccountStorage.getCurrentAccount()?.completeAddress

    const currentTokens = accountTokenService.getCurrentAccountTokens()

    if (!checkIsSameAccount(accountCompleteAddress)) {
      setAssetsLoading(false)
      return
    }

    if (currentTokens.length === 0) {
      console.log("No tokens found. len: ", currentTokens.length)
      setAssets([])
      setAssetsLoading(false)
      return
    }

    if (skipLocal) {
      await getAssets(currentTokens, accountCompleteAddress) // from rollup
    } else {
      await getAssets(currentTokens, accountCompleteAddress, !skipLocal) // from local stroage
      await getAssets(currentTokens, accountCompleteAddress)
    }

    setAssetsLoading(false)
  }

  const abortBalanceLoading = async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }

  return {
    // services
    tokenService,
    accountTokenService,

    // assets
    assets,
    selectedAsset,
    saveSelectedAsset,
    loadAssets,
    assetsLoading,
    globalTokens,

    useTokenActionHook,
    abortBalanceLoading,
  }
}

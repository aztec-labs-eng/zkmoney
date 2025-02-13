import { useEffect, useState } from "react"
import { AccountTokenService, ASSET_CONSTANTS, TokenService } from "src/backend"
import { useTokenAction } from "./useTokenAction"
import { Asset, Balances, Token } from "src/types"
import { useAccountContext, usePXEContext } from "src/contexts"

export const useAsset = () => {
  const { pxe } = usePXEContext()
  const { kernelAccount, accountStorage, transactionService } = useAccountContext()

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

  const checkIsSameAccount = (accountCompleteAddress: string | undefined) => {
    if (!accountStorage || !accountCompleteAddress) return false
    const currentAccount = accountStorage.getCurrentAccount()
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

  const [assetsLoading, setAssetsLoading] = useState(false)

  // Initialize services and load global tokens
  useEffect(() => {
    const initializeTokenService = () => {
      if (!pxe || !kernelAccount || !transactionService || tokenService) return
      const _tokenService = new TokenService(pxe, kernelAccount, transactionService)
      setTokenService(_tokenService)
    }

    const initializeAccountTokenService = () => {
      if (!accountStorage || !tokenService || !pxe || accountTokenService) return
      const _accountTokenService = new AccountTokenService(accountStorage, tokenService, pxe)
      setAccountTokenService(_accountTokenService)
    }

    initializeTokenService()
    initializeAccountTokenService()
  }, [pxe, accountStorage, kernelAccount, transactionService, tokenService, accountTokenService])

  // Keep track of all tokens across accounts
  useEffect(() => {
    if (!accountTokenService || !tokenService) return

    const allAccounts = accountStorage?.getAccounts() || []
    const allTokens = new Set<string>()
    
    // Store original index
    const originalIndex = accountStorage?.getCurrentIndex()
    
    // First collect all tokens from all accounts
    allAccounts.forEach((account) => {
      account.tokens.forEach((tokenAddress) => {
        const token = tokenService.getTokens().find(t => t.address === tokenAddress)
        if (token) {
          // Add token info to global token service if not already present
          tokenService.addToken({
            address: token.address,
            name: token.name,
            symbol: token.symbol,
            decimals: token.decimals,
            logo: token.logo,
          })
          allTokens.add(JSON.stringify(token))
        }
      })
    })

    // Restore original index
    if (originalIndex !== undefined) {
      accountStorage?.setCurrentIndex(originalIndex)
    }

    const tokens = Array.from(allTokens).map(tokenStr => {
      const token = JSON.parse(tokenStr)
      const constAssetParams = ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS]
      return {
        ...token,
        ...constAssetParams,
      }
    })
    setGlobalTokens(tokens)
  }, [accountTokenService, accountStorage, tokenService])

  const getAssets = async (
    accountCompleteAddress: string | undefined,
    isLocal: boolean = false,
  ) => {
    if (!accountTokenService || !tokenService) return

    // Single account check at the start
    if (!checkIsSameAccount(accountCompleteAddress)) {
      console.log("Not the same account. accountCompleteAddress:", accountCompleteAddress)
      return
    }

    let balances: Balances = {}
    try {
      if (isLocal) {
        balances = await accountTokenService.getAccountBalancesFromLocalStorage()
      } else {
        balances = await accountTokenService.getAccountBalances()
      }

      // Get current account's token addresses
      const currentAccount = accountStorage?.getCurrentAccount()
      if (!currentAccount) return

      // Map through current account's tokens and get their balances
      const updatedAssets = currentAccount.tokens.map((tokenAddress) => {
        const token = tokenService.getTokens().find(t => t.address === tokenAddress)
        if (!token) return null

        const constAssetParams = ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS]
        const tokenBalances = balances[tokenAddress] ?? {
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
      }).filter((asset): asset is Asset => asset !== null)

      console.log("Updated assets:", updatedAssets)
      setAssets(updatedAssets)

      const _selectedAsset = updatedAssets.find(
        (asset) => asset.address === selectedAsset?.address
      )
      if (_selectedAsset) {
        saveSelectedAsset(_selectedAsset)
      }
    } catch (error) {
      console.error("Error loading assets:", error)
      setAssets([])
    }
  }

  const loadAssets = async (skipLocal: boolean = false) => {
    if (!accountTokenService) return
    
    setAssetsLoading(true)
    const accountCompleteAddress = accountStorage?.getCurrentAccount()?.completeAddress
    
    try {
      if (skipLocal) {
        await getAssets(accountCompleteAddress)
      } else {
        await getAssets(accountCompleteAddress, true)
        await getAssets(accountCompleteAddress)
      }
    } catch (error) {
      console.error("Error in loadAssets:", error)
      setAssets([])
    } finally {
      setAssetsLoading(false)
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
  }
}

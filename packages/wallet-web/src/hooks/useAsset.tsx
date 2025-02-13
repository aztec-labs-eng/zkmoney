import { useEffect, useState } from "react"
import { AccountStorage, AccountTokenService, ASSET_CONSTANTS, TokenService } from "src/backend"
import { useTokenAction } from "./useTokenAction"
import { Asset, Balances, Token } from "src/types"
import { useAccountContext, usePXEContext } from "src/contexts"

export const useAsset = () => {
  const { pxe } = usePXEContext()
  const { kernelAccount } = useAccountContext()

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [accountTokenService, setAccountTokenService] = useState<AccountTokenService | null>(null)

  const useTokenActionHook = useTokenAction(tokenService!)

  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(() => {
    if (typeof window === "undefined") return undefined
    const storedAsset = localStorage.getItem("obsidion_selected_asset")
    return storedAsset ? JSON.parse(storedAsset) : undefined
  })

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

  const [assetsLoading, setAssetsLoading] = useState(false)

  useEffect(() => {
    const initializeTokenService = () => {
      if (!pxe || !kernelAccount || tokenService) return
      const _tokenService = new TokenService(pxe, kernelAccount)
      setTokenService(_tokenService)
    }

    const initializeAccountTokenService = () => {
      if (!tokenService || !pxe || accountTokenService || !kernelAccount) return
      const _accountTokenService = new AccountTokenService(pxe, kernelAccount)
      setAccountTokenService(_accountTokenService)
    }

    initializeTokenService()
    initializeAccountTokenService()
  }, [pxe, kernelAccount, tokenService, accountTokenService])

  const getAssets = async (
    tokens: Token[],
    accountCompleteAddress: string | undefined,
    isLocal: boolean = false,
  ) => {
    console.log("getAssets...")
    console.log("getAssets assets: ", assets)
    if (!accountTokenService) return

    let balances: Balances = {}

    if (isLocal) {
      console.log("getAssets (local)...")
      balances = await accountTokenService.getAccountBalancesFromLocalStorage()
      console.log("balances in getAssets (local): ", balances)
    } else {
      console.log("getAssets (rollup)...")
      balances = await accountTokenService.getAccountBalances()
      console.log("balances in getAssets (rollup): ", balances)
    }
    if (!checkIsSameAccount(accountCompleteAddress)) {
      console.log("Not the same account. accountCompleteAddress: ", accountCompleteAddress)
      return
    }

    const updatedAssets = tokens.map((token) => {
      const constAssetParams = ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS]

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

    if (!checkIsSameAccount(accountCompleteAddress)) {
      console.log("Not the same account. accountCompleteAddress: ", accountCompleteAddress)
      return
    }

    setAssets(updatedAssets)

    const storedAsset = localStorage.getItem("obsidion_selected_asset")
    if (storedAsset) {
      const storedAssetObj = JSON.parse(storedAsset)
      const _selectedAsset = updatedAssets.find((asset) => asset.address === storedAssetObj.address)

      if (_selectedAsset) {
        saveSelectedAsset(_selectedAsset)
      }
    }
  }

  const loadAssets = async (skipLocal: boolean = false) => {
    console.log("loadAssets...")
    console.log("accountTokenService in loadAssets: ", accountTokenService)
    console.log("tokenService in loadAssets: ", tokenService)
    if (!accountTokenService) return
    console.log("accountTokenService exists")
    setAssetsLoading(true)
    const accountCompleteAddress = AccountStorage.getCurrentAccount()?.completeAddress

    const currentTokens = accountTokenService.getCurrentAccountTokens()
    console.log("currentTokens in loadAssets: ", currentTokens)

    if (!checkIsSameAccount(accountCompleteAddress)) {
      console.log("Not the same account. accountCompleteAddress: ", accountCompleteAddress)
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

    useTokenActionHook,
  }
}

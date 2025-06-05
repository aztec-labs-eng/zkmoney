import { useEffect, useState, useRef } from "react"
import {
  AccountStorage,
  ASSET_CONSTANTS,
  BalanceStorage,
  TokenService,
  TokenStorage,
  Balance,
  Balances,
  Token,
  faucetAssets,
  NetworkStorage,
  ContractService,
  ContractName,
} from "src/backend"
import { Asset } from "src/types"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { POPUP_MESSAGE_TYPES, useBroadCastChannel } from "./useBroadCastChannel"
import { assert } from "ts-essentials"
import { compAddrToAztecAddr } from "src/utils"

export const useAsset = () => {
  const { pxe, aztecNode } = useNetworkContext()
  const { kernelAccount } = useAccountContext()
  const { channelRef, validateEvent } = useBroadCastChannel()

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [globalTokens, setGlobalTokens] = useState<Token[]>([])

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
    if (!pxe || !aztecNode || !kernelAccount) return

    const initializeTokenService = async () => {
      if (tokenService && tokenService.userWallet.getAddress().equals(kernelAccount.getAddress())) {
        return
      }

      // const newTokenService = new TokenService(pxe, aztecNode, kernelAccount)
      const newTokenService = await TokenService.create(pxe, aztecNode, kernelAccount)
      setTokenService(newTokenService)
    }

    initializeTokenService()
  }, [pxe, aztecNode, kernelAccount, tokenService])
  // }, [pxe, aztecNode, kernelAccount])

  // Keep track of all tokens
  useEffect(() => {
    if (!tokenService) return

    // Get all registered tokens
    const allTokens = new Set<string>()

    // Get all tokens from TokenStorage
    const tokens = TokenStorage.getTokens()

    // Add all tokens to the set
    tokens.forEach((token) => {
      TokenStorage.addToken({
        address: token.address,
        name: token.name,
        symbol: token.symbol,
        decimals: token.decimals,
      })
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
  }, [tokenService])

  const getAssets = async (
    tokens: Token[],
    accountCompleteAddress: string | undefined,
    isLocal = false,
  ) => {
    if (!tokenService) {
      console.log("No tokenService found in getAssets")
      return
    }

    if (!kernelAccount) {
      console.log("No kernelAccount found in getAssets")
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

      const currentAccount = AccountStorage.getCurrentAccount()
      assert(currentAccount, "No account selected")

      const address = await compAddrToAztecAddr(currentAccount.completeAddress)

      if (!address.equals(kernelAccount.getAddress())) {
        console.log("Current account address does not match")
        setAssetsLoading(false)
        return
      }

      let balances: Balances | undefined = {}
      if (isLocal) {
        // Get all tokens instead of account tokens

        // Check balances for all tokens
        tokens.forEach((token) => {
          const balance = BalanceStorage.getBalance(currentAccount.completeAddress, token.address)
          if (balances && balance) {
            balances[token.address] = balance
          }
        })
      } else {
        if (assetsLoading) {
          console.log("[tokenService.getAccountBalances] Skipping, already fetching balances")
          setAssetsLoading(false)
          return
        }

        balances = await tokenService.getBalances(kernelAccount, tokens, signal)
        console.log("fetchedBalances: ", balances)

        if (!balances) {
          console.log("No balances found in getAssets")
          setAssetsLoading(false)
          return
        }

        for (const [token, balance] of Object.entries(balances)) {
          BalanceStorage.updateBalance(currentAccount.completeAddress, token, balance as Balance)
        }

        console.log("[tokenService.getAccountBalances] balances: ", balances)
      }

      // if no balances, likely meaning its aborted, so set assetsLoading to false
      if (!balances) {
        console.log("No balances found in getAssets")
        setAssetsLoading(false)
        return
      }

      // Map through tokens and get their balances
      const updatedAssets = tokens
        .map((token) => {
          let constAssetParams = matchTokenToAssetConstant(token)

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
        // Filter out tokens with 0 balance
        .filter((asset) => asset.balance > 0)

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
    if (nameLower.includes("ethereum") || nameLower === "eth") {
      return ASSET_CONSTANTS.ETH
    } else if (nameLower.includes("dai") || nameLower === "dai stablecoin") {
      return ASSET_CONSTANTS.DAI
    } else if (nameLower.includes("usd coin") || nameLower === "usdc") {
      return ASSET_CONSTANTS.USDC
    }

    // 4. Default to unknown if no matches found
    return ASSET_CONSTANTS.ANY
  }

  const updateAssetPrices = async () => {
    if (!tokenService) return

    try {
      const priceData = await tokenService.getTokenPrice()

      if (!priceData) return false

      // Check which data format we received
      let ethData = null

      if (priceData.ethereum) {
        // Direct API response or email registry response
        ethData = priceData.ethereum
      } else if (priceData.eth) {
        // Alternate format
        ethData = priceData.eth
      }

      if (ethData && ethData.usd) {
        ASSET_CONSTANTS.ETH.price = ethData.usd
        ASSET_CONSTANTS.ETH.change = parseFloat((ethData.usd_24h_change || 0).toFixed(2))
        ASSET_CONSTANTS.ETH.changeAmount = parseFloat(
          ((ethData.usd * (ethData.usd_24h_change || 0)) / 100).toFixed(2),
        )
      }

      // Keep DAI and USDC at 1.0 USD
      ASSET_CONSTANTS.DAI.price = 1.0
      ASSET_CONSTANTS.USDC.price = 1.0

      console.log("Updated asset prices:", {
        ETH: ASSET_CONSTANTS.ETH.price,
        DAI: ASSET_CONSTANTS.DAI.price,
        USDC: ASSET_CONSTANTS.USDC.price,
      })

      return true
    } catch (error) {
      console.error("Error updating asset prices:", error)
      return false
    }
  }

  const loadAssets = async (skipLocal = false) => {
    console.log("loadAssets...")
    if (!tokenService) return
    setAssetsLoading(true)
    const accountCompleteAddress = AccountStorage.getCurrentAccount()?.completeAddress

    // Get all tokens, not just current account tokens
    const allTokens = TokenStorage.getTokens()

    // if testnet, push faucet assets to tokens (avoiding duplicates)
    if (NetworkStorage.isProd()) {
      // Get existing symbols to avoid duplicates
      const existingSymbols = new Set(allTokens.map((token) => token.symbol.toLowerCase()))

      // Filter out faucet assets that already exist
      const newFaucetAssets = faucetAssets.filter(
        (asset) => !existingSymbols.has(asset.symbol.toLowerCase()),
      )

      const tokens = []
      for (const asset of newFaucetAssets) {
        const address = await ContractService.getInstance().getContractAddress(
          asset.symbol as ContractName,
        )

        if (!address) {
          console.log("No address found for the asset")
          continue
        }

        tokens.push({
          address: address.toString(),
          name: asset.name,
          symbol: asset.symbol,
          decimals: asset.decimals,
        })
      }

      allTokens.push(...tokens)
    }

    // Update asset prices
    await tokenService.getTokenPrice()
    await updateAssetPrices()

    if (!checkIsSameAccount(accountCompleteAddress)) {
      setAssetsLoading(false)
      return
    }

    if (allTokens.length === 0) {
      console.log("No tokens found. len: ", allTokens.length)
      setAssets([])
      setAssetsLoading(false)
      return
    }

    if (skipLocal) {
      await getAssets(allTokens, accountCompleteAddress) // from rollup
    } else {
      await getAssets(allTokens, accountCompleteAddress, !skipLocal) // from local storage
      await getAssets(allTokens, accountCompleteAddress)
    }

    setAssetsLoading(false)
  }

  const abortBalanceLoading = async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      console.log("Received event in useAccount: ", event)
      const isValid = await validateEvent(event)
      if (!isValid) {
        console.warn("Invalid message event in useAccount")
        return
      }

      const message = event.data
      console.log("message in useAccount: ", message)

      // Handle specific message types
      switch (message.type) {
        case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ:
          console.log("Received OBSIDION_LOAD_ASSET_REQ request")
          loadAssets()
          break
        default:
          console.warn("Unhandled message type in BroadcastChannel:", message.type)
      }
    }
    channelRef.current?.addEventListener("message", handleMessage)

    // Cleanup function to remove the event listener
    return () => {
      channelRef.current?.removeEventListener("message", handleMessage)
    }
  }, [kernelAccount, tokenService, pxe])

  return {
    // services
    tokenService,

    // assets
    assets,
    selectedAsset,
    saveSelectedAsset,
    loadAssets,
    assetsLoading,
    globalTokens,

    abortBalanceLoading,
  }
}

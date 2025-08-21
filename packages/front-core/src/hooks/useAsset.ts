import { useEffect, useState, useCallback } from "react"
import { type AztecAddress } from "@aztec/aztec.js"
import { AccountStorage, BalanceStorage, TokenStorage, NetworkStorage } from "src/backend"
import {
  TokenService,
  Balance,
  Balances,
  Token,
  ContractService,
  ContractName,
  Visibility,
} from "@obsidion/sdk"
import { Asset } from "src/types"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { compAddrToAztecAddr, ASSET_CONSTANTS, faucetAssets } from "src/utils"
// import { POPUP_MESSAGE_TYPES, useBroadCastChannel } from "./useBroadCastChannel"

const SELECTED_ASSET_KEY = "obsidion_selected_asset"

type LoadAssetsOptions = {
  skipLocal?: boolean
  onlyPrivateOrPublic?: Visibility
  tokensToUpdateBalance?: Token[]
  bypassLoadingCheck?: boolean
}

export const useAsset = () => {
  const { pxe, aztecNode } = useNetworkContext()
  const { obsidionAccount } = useAccountContext()
  // const { channelRef, validateEvent } = useBroadCastChannel()

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [globalTokens, setGlobalTokens] = useState<Token[]>([])

  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(() => {
    if (typeof window === "undefined") return undefined
    const storedAsset = localStorage.getItem(SELECTED_ASSET_KEY)
    return storedAsset ? JSON.parse(storedAsset) : undefined
  })
  const [assetsLoading, setAssetsLoading] = useState(false)

  // Initialize services and load global tokens
  useEffect(() => {
    if (!pxe || !aztecNode || !obsidionAccount) return

    const initializeTokenService = async () => {
      if (
        tokenService &&
        tokenService.userWallet.getAddress().equals(obsidionAccount.getAddress())
      ) {
        return
      }

      const newTokenService = await TokenService.create(pxe, aztecNode, obsidionAccount)
      setTokenService(newTokenService)
    }

    initializeTokenService()
  }, [pxe, aztecNode, tokenService, obsidionAccount])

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

  const loadAssets = async (options: LoadAssetsOptions = {}) => {
    const { skipLocal, onlyPrivateOrPublic, tokensToUpdateBalance, bypassLoadingCheck } = options

    if (!tokenService || (assetsLoading && !bypassLoadingCheck)) {
      console.log("Skipping loadAssets, already loading or no tokenService")
      return
    }

    console.log("loadAssets w/ options: ", options)
    setAssetsLoading(true)

    if (!(await checkIsSameAccount(tokenService.userWallet.getAddress()))) {
      setAssetsLoading(false)
      return
    }

    // Get all tokens, not just current account tokens
    let tokensToLoad = tokensToUpdateBalance ?? (await TokenStorage.get().getTokens())

    // if testnet, push faucet assets to tokens (avoiding duplicates)
    if (await NetworkStorage.get().isProd()) {
      tokensToLoad = await addFaucetAssetsOnTestnet(
        tokensToLoad,
        tokensToUpdateBalance !== undefined && tokensToUpdateBalance.length > 0,
      )
    }

    // Update asset prices
    await updateAssetPrices()

    if (tokensToLoad.length === 0) {
      console.log("No tokens found. len: ", tokensToLoad.length)
      setAssets([])
      setAssetsLoading(false)
      return
    }

    if (skipLocal) {
      await getAssets(tokenService, tokensToLoad, false, onlyPrivateOrPublic) // from rollup
    } else {
      getAssets(tokenService, tokensToLoad, !skipLocal, onlyPrivateOrPublic) // from local storage
      await getAssets(tokenService, tokensToLoad, false, onlyPrivateOrPublic)
    }

    setAssetsLoading(false)
  }

  const getAssets = async (
    tokenService: TokenService,
    tokens: Token[],
    isLocal = false,
    onlyPrivateOrPublic?: Visibility,
  ) => {
    try {
      let balances: Balances | undefined = {}
      if (isLocal) {
        // Check balances for all tokens
        tokens.forEach(async (token) => {
          const balance = await BalanceStorage.get().getBalance(
            tokenService.userWallet.getCompleteAddress().toString(),
            token.address,
          )
          if (balances && balance) {
            balances[token.address] = balance
          }
        })

        // if no balances, likely meaning its aborted, so set assetsLoading to false
        if (!balances) {
          console.log("No balances from local storage found in getAssets")
          setAssetsLoading(false)
          return
        }
      } else {
        balances = await tokenService.getBalances(
          tokens,
          tokenService.userWallet,
          onlyPrivateOrPublic,
        )

        if (balances === undefined) {
          console.log("No balances found from on-chain in getAssets")
          setAssetsLoading(false)
          return
        }

        if (!(await checkIsSameAccount(tokenService.userWallet.getAddress()))) {
          setAssetsLoading(false)
          return
        }

        for (const [token, balance] of Object.entries(balances)) {
          await BalanceStorage.get().updateBalance(
            tokenService.userWallet.getCompleteAddress().toString(),
            token,
            balance as Balance,
            onlyPrivateOrPublic,
          )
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
          return createAssetWithBalance(token, isBalanceFetched, balances, onlyPrivateOrPublic)
        })
        .filter((asset) => asset.balance > 0)
        .sort((a, b) => a.symbol.localeCompare(b.symbol))

      if (!(await checkIsSameAccount(tokenService.userWallet.getAddress()))) {
        setAssetsLoading(false)
        return
      }

      // 4. Set assets
      setAssets(assetsWithBalances)

      const storedAsset = localStorage.getItem(SELECTED_ASSET_KEY)
      if (storedAsset) {
        const storedAssetObj = JSON.parse(storedAsset)
        const _selectedAsset = assetsWithBalances.find(
          (asset: Asset) => asset.address === storedAssetObj.address,
        )

        if (_selectedAsset) {
          saveSelectedAsset(_selectedAsset)
        }
      }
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
    balances: Balances,
    onlyPrivateOrPublic?: Visibility,
  ) => {
    const constAssetParams = matchTokenToAssetConstant(token)

    // search for token in balances
    const tokenBalance = balances[token.address] || undefined

    // search for token in assets
    const existingAsset = assets?.find((asset) => asset.address === token.address)

    // Default fallback values from existing asset or 0
    const defaultPrivateBalance = existingAsset?.privateBalance ?? 0
    const defaultPublicBalance = existingAsset?.publicBalance ?? 0

    let privateBalance: number
    let publicBalance: number

    if (isBalanceFetched && onlyPrivateOrPublic === Visibility.PRIVATE) {
      privateBalance = tokenBalance?.privateBalance ?? 0
      publicBalance = defaultPublicBalance
    } else if (isBalanceFetched && onlyPrivateOrPublic === Visibility.PUBLIC) {
      privateBalance = defaultPrivateBalance
      publicBalance = tokenBalance?.publicBalance ?? defaultPublicBalance
    } else {
      // For both isBalanceFetched without restrictions and !isBalanceFetched cases
      privateBalance = tokenBalance?.privateBalance ?? defaultPrivateBalance
      publicBalance = tokenBalance?.publicBalance ?? defaultPublicBalance
    }

    return {
      ...constAssetParams,
      ...token,
      balance: privateBalance + publicBalance,
      publicBalance,
      privateBalance,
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
        ASSET_CONSTANTS.WETH.price = ethData.usd
        ASSET_CONSTANTS.WETH.change = parseFloat((ethData.usd_24h_change || 0).toFixed(2))
        ASSET_CONSTANTS.WETH.changeAmount = parseFloat(
          ((ethData.usd * (ethData.usd_24h_change || 0)) / 100).toFixed(2),
        )
      }

      // Keep DAI and USDC at 1.0 USD
      ASSET_CONSTANTS.DAI.price = 1.0
      ASSET_CONSTANTS.USDC.price = 1.0

      console.log("Updated asset prices:", {
        WETH: ASSET_CONSTANTS.WETH.price,
        DAI: ASSET_CONSTANTS.DAI.price,
        USDC: ASSET_CONSTANTS.USDC.price,
      })

      return true
    } catch (error) {
      console.error("Error updating asset prices:", error)
      return false
    }
  }

  const checkIsSameAccount = async (accountAddressFromState: AztecAddress) => {
    if (!accountAddressFromState) return false
    const currentAccount = await AccountStorage.get().getCurrentAccount()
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

  const saveSelectedAsset = useCallback((asset: Asset | undefined) => {
    if (typeof window === "undefined") return
    if (asset) {
      setSelectedAsset(asset)
      localStorage.setItem(SELECTED_ASSET_KEY, JSON.stringify(asset))
    } else {
      setSelectedAsset(undefined)
      localStorage.removeItem(SELECTED_ASSET_KEY)
    }
  }, [])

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

  // useEffect(() => {
  //   const handleMessage = async (event: MessageEvent) => {
  //     console.log("Received event in useAccount: ", event)
  //     const isValid = await validateEvent(event)
  //     if (!isValid) {
  //       console.warn("Invalid message event in useAccount")
  //       return
  //     }

  //     const message = event.data
  //     console.log("message in useAccount: ", message)

  //     // Handle specific message types
  //     switch (message.type) {
  //       case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ:
  //         console.log("Received OBSIDION_LOAD_ASSET_REQ request")
  //         loadAssets({ bypassLoadingCheck: true })
  //         break
  //       default:
  //         console.warn("Unhandled message type in BroadcastChannel:", message.type)
  //     }
  //   }
  //   channelRef.current?.addEventListener("message", handleMessage)

  //   // Cleanup function to remove the event listener
  //   return () => {
  //     channelRef.current?.removeEventListener("message", handleMessage)
  //   }
  // }, [obsidionAccount, tokenService, pxe, loadAssets, validateEvent, channelRef])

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
  }
}

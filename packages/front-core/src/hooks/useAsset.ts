import { useEffect, useState, useCallback } from "react"
import { type AztecAddress } from "@aztec/aztec.js"
import {
  AccountStorage,
  BalanceStorage,
  TokenStorage,
  NetworkStorage,
  SelectedAssetStorage,
  TokenPriceStorage,
} from "src/backend"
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
import { useAccountContext, useAztecContext } from "src/contexts"
import { compAddrToAztecAddr, ASSET_CONSTANTS, faucetAssets } from "src/utils"
import { UseCommunicator } from "./useAccount"

export type LoadAssetsOptions = {
  onlyLocal?: boolean
  skipLocal?: boolean
  onlyPrivateOrPublic?: Visibility
  tokensToUpdateBalance?: Token[]
  bypassLoadingCheck?: boolean
  tokenService?: TokenService
}

let bypassLoadingCheckCounter = 0

export const useAsset = (useCommunicator: UseCommunicator) => {
  const { pxe, aztecNode } = useAztecContext()
  const { obsidionAccount } = useAccountContext()

  const [tokenService, setTokenService] = useState<TokenService | null>(null)
  const [globalTokens, setGlobalTokens] = useState<Token[]>([])

  const [assets, setAssets] = useState<Asset[] | null>(null)
  const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(undefined)
  const [assetsLoading, setAssetsLoading] = useState(false)

  useEffect(() => {
    const initializeSelectedAsset = async () => {
      const storedAsset = await SelectedAssetStorage.get().getSelectedAsset()
      if (storedAsset) {
        setSelectedAsset(storedAsset)
      }
    }
    initializeSelectedAsset()
  }, [])

  // Initialize services and load global tokens
  useEffect(() => {
    if (!pxe || !aztecNode || !obsidionAccount) return

    const initializeTokenService = async () => {
      if (tokenService) {
        if (!tokenService.userWallet.getAddress().equals(obsidionAccount.getAddress())) {
          await tokenService.setUserWallet(obsidionAccount)
        }
      } else {
        const newTokenService = TokenService.create(pxe, aztecNode, obsidionAccount)
        setTokenService(newTokenService)

        loadAssets({
          skipLocal: true,
          bypassLoadingCheck: true,
          tokenService: newTokenService,
        })
      }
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
    const { onlyLocal, skipLocal, onlyPrivateOrPublic, tokensToUpdateBalance, bypassLoadingCheck } =
      options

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

    console.log("loadAssets w/ options: ", options)
    bypassLoadingCheckCounter += bypassLoadingCheck ? 1 : 0
    const currentBypassLoadingCheckCounter = bypassLoadingCheckCounter
    setAssetsLoading(true)

    let accountCompAddress

    if (_tokenService) {
      accountCompAddress = _tokenService.userWallet.getCompleteAddress().toString()
    } else if (!_tokenService && onlyLocal) {
      const accountFromStorage = await AccountStorage.get().getCurrentAccount()
      if (!accountFromStorage) {
        console.log("No account from storage found in loadAssets")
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

    // Update asset prices
    await updateAssetPrices()

    if (tokensToLoad.length === 0) {
      console.log("No tokens found. len: ", tokensToLoad.length)
      setAssets([])
      setAssetsLoading(false)
      return
    }

    if (skipLocal && !onlyLocal) {
      await getAssets(tokensToLoad, false, accountCompAddress, _tokenService, onlyPrivateOrPublic) // only on-chain
    } else if (!skipLocal && onlyLocal) {
      getAssets(tokensToLoad, true, accountCompAddress, _tokenService, onlyPrivateOrPublic) // only local storage
    } else if (!skipLocal && !onlyLocal) {
      getAssets(tokensToLoad, !skipLocal, accountCompAddress, _tokenService, onlyPrivateOrPublic)
      await getAssets(tokensToLoad, false, accountCompAddress, _tokenService, onlyPrivateOrPublic)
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
    onlyPrivateOrPublic?: Visibility,
  ) => {
    try {
      let balances: Balances | undefined = {}
      if (isLocal) {
        tokens.forEach(async (token) => {
          const balance = await BalanceStorage.get().getBalance(accountCompAddress, token.address)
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
        if (!tokenService) {
          console.log("No tokenService found in getAssets for on-chain balances")
          setAssetsLoading(false)
          return
        }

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

        if (
          tokenService &&
          !(await checkIsSameAccount(await compAddrToAztecAddr(accountCompAddress)))
        )
          return

        for (const [token, balance] of Object.entries(balances)) {
          await BalanceStorage.get().updateBalance(
            accountCompAddress,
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

      if (
        tokenService && // if tokenService is null, no need to check if same account
        !(await checkIsSameAccount(await compAddrToAztecAddr(accountCompAddress)))
      )
        return

      // 4. Set assets
      setAssets(assetsWithBalances)

      const storedAsset = await SelectedAssetStorage.get().getSelectedAsset()
      if (storedAsset) {
        const _selectedAsset = assetsWithBalances.find(
          (asset: Asset) => asset.address === storedAsset.address,
        )

        if (_selectedAsset) {
          await saveSelectedAsset(_selectedAsset)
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
    try {
      // If tokenService is available, fetch from server and store in local storage
      if (tokenService) {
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
          // Store price data in local storage
          await TokenPriceStorage.get().setTokenPrice("ethereum", {
            usd: ethData.usd,
            usd_24h_change: ethData.usd_24h_change || 0,
          })

          // Update ASSET_CONSTANTS with fresh data
          ASSET_CONSTANTS.WETH.price = ethData.usd
          ASSET_CONSTANTS.WETH.change = parseFloat((ethData.usd_24h_change || 0).toFixed(2))
          ASSET_CONSTANTS.WETH.changeAmount = parseFloat(
            ((ethData.usd * (ethData.usd_24h_change || 0)) / 100).toFixed(2),
          )
        }

        // Keep DAI and USDC at 1.0 USD (also store in local storage for consistency)
        await TokenPriceStorage.get().setTokenPrice("dai", { usd: 1.0, usd_24h_change: 0 })
        await TokenPriceStorage.get().setTokenPrice("usdc", { usd: 1.0, usd_24h_change: 0 })

        ASSET_CONSTANTS.DAI.price = 1.0
        ASSET_CONSTANTS.USDC.price = 1.0

        console.log("Updated asset prices from server:", {
          WETH: ASSET_CONSTANTS.WETH.price,
          DAI: ASSET_CONSTANTS.DAI.price,
          USDC: ASSET_CONSTANTS.USDC.price,
        })
      } else {
        // If tokenService is null, fetch from local storage
        const storedEthPrice = await TokenPriceStorage.get().getTokenPrice("ethereum")
        const storedDaiPrice = await TokenPriceStorage.get().getTokenPrice("dai")
        const storedUsdcPrice = await TokenPriceStorage.get().getTokenPrice("usdc")

        if (storedEthPrice) {
          ASSET_CONSTANTS.WETH.price = storedEthPrice.usd
          ASSET_CONSTANTS.WETH.change = parseFloat(storedEthPrice.usd_24h_change.toFixed(2))
          ASSET_CONSTANTS.WETH.changeAmount = parseFloat(
            ((storedEthPrice.usd * storedEthPrice.usd_24h_change) / 100).toFixed(2),
          )
        }

        if (storedDaiPrice) {
          ASSET_CONSTANTS.DAI.price = storedDaiPrice.usd
        }

        if (storedUsdcPrice) {
          ASSET_CONSTANTS.USDC.price = storedUsdcPrice.usd
        }

        console.log("Updated asset prices from local storage:", {
          WETH: ASSET_CONSTANTS.WETH.price,
          DAI: ASSET_CONSTANTS.DAI.price,
          USDC: ASSET_CONSTANTS.USDC.price,
        })
      }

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

  const saveSelectedAsset = useCallback(async (asset: Asset | undefined) => {
    if (asset) {
      setSelectedAsset(asset)
      await SelectedAssetStorage.get().setSelectedAsset(asset)
    } else {
      setSelectedAsset(undefined)
      await SelectedAssetStorage.get().setSelectedAsset(undefined)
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

  useCommunicator({
    tokenService,
    loadAssets,
  })

  return {
    // services
    tokenService,

    // assets
    assets,
    setAssets,
    selectedAsset,
    saveSelectedAsset,
    loadAssets,
    assetsLoading,
    globalTokens,
  }
}

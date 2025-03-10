import { AccountWallet } from "@aztec/aztec.js"
import { AztecAddress, CompleteAddress } from "@aztec/circuits.js"
import { assert } from "ts-essentials"
import { daiLogo, ethLogo, unknownLogo, usdcLogo } from "src/assets"
import { getTestAccounts } from "src/utils"
import { TokenService, AccountStorage, NetworkStorage, AddressStorage } from "./index"
import { AccountState, Token } from "src/types"

export class FaucetService {
  private tokenService: TokenService

  constructor(tokenService: TokenService) {
    this.tokenService = tokenService
  }

  public async deployAndFaucet() {
    console.log("deployAndFaucet...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    const faucetAssets = getFaucetAssets()

    const id = currentAccount.tokens.length
    assert(id <= faucetAssets.length, "No more tokens to deploy")

    const tokens = this.tokenService.getTokens()
    console.log("tokens in deployAndFaucet: ", tokens)

    const testAcc = (await getTestAccounts(this.tokenService.pxe))[0]

    if (tokens.length === 0) {
      if (NetworkStorage.isProd()) {
        // Fetch the address from the server
        const fetchedTokenAddresses = await AddressStorage.getTokenAddresses()
        console.log("fetchedTokenAddresses in deployAndFaucet: ", fetchedTokenAddresses)
        if (fetchedTokenAddresses) {
          const tokenPromises = Object.entries(fetchedTokenAddresses).map(
            async ([symbol, address]) => {
              console.log("symbol in deployAndFaucet: ", symbol, "address: ", address)
              // temp measure to skip non ETH tokens
              if (symbol !== "ETH") {
                return
              }

              const asset = faucetAssets.find((asset) => asset.symbol === symbol)
              console.log("asset in deployAndFaucet: ", asset)
              if (asset) {
                const token = {
                  address: address,
                  name: asset.name,
                  symbol: asset.symbol,
                  decimals: asset.decimals,
                }
                await this.getFaucet(currentAccount, token, asset.amount, true, testAcc)
              }
            },
          )

          await Promise.all(tokenPromises)
        }
      } else {
        // Deploy tokens
        const deployPromises = faucetAssets.map(async (asset) => {
          let token = {
            address: AztecAddress.ZERO.toString(),
            name: asset.name,
            symbol: asset.symbol,
            decimals: asset.decimals,
          }

          const address = await this.tokenService.deployToken(testAcc, token)
          token.address = address.toString()

          await this.getFaucet(currentAccount, token, asset.amount, false, testAcc)
        })

        await Promise.all(deployPromises)
      }
    } else {
      const faucetPromises = tokens.map(async (token, i) => {
        console.log("token in deployAndFaucet: ", token)
        const amount = faucetAssets[i].amount ? faucetAssets[i].amount : "1000"
        await this.getFaucet(currentAccount, token, amount, true, testAcc)
      })

      await Promise.all(faucetPromises)
    }
  }

  public async getFaucet(
    account: AccountState,
    token: Token,
    amount: string,
    skipMint: boolean,
    wallet: AccountWallet,
  ) {
    const accAddress = (await CompleteAddress.fromString(account.completeAddress)).address

    if (!skipMint) {
      await Promise.all([
        this.tokenService.mintToken(token, amount, true, wallet),
        this.tokenService.mintToken(token, amount, false, wallet),
      ])
    }

    // Run both token transfers concurrently
    const getTokenPromises = []

    // temp measure to skip public token transfers on devnet
    if (!NetworkStorage.isProd()) {
      getTokenPromises.push(this.tokenService.sendToken(token, accAddress, amount, true, wallet))
    }

    getTokenPromises.push(this.tokenService.sendToken(token, accAddress, amount, false, wallet))

    await Promise.all(getTokenPromises)

    await this.tokenService.addTokenToAccount(token)
  }
}

const getFaucetAssets = () => {
  const networkType = NetworkStorage.getNetwork().type
  if (networkType === "devnet") {
    return [faucetAssets[0]]
  } else {
    return faucetAssets
  }
}

const faucetAssets = [
  {
    name: "Ethereum",
    symbol: "ETH",
    decimals: 18,
    amount: "3",
  },
  {
    name: "Dai Stablecoin",
    symbol: "DAI",
    decimals: 18,
    amount: "1000",
  },
  {
    name: "USD Coin",
    symbol: "USDC",
    decimals: 6,
    amount: "1000",
  },
]

export const ASSET_CONSTANTS = {
  ETH: {
    price: 2851.77,
    change: 1.34,
    changeAmount: 164.64,
    logo: ethLogo,
  },
  DAI: {
    price: 1.0,
    change: 0.02,
    changeAmount: 0.12,
    logo: daiLogo,
  },
  USDC: {
    price: 1.0,
    change: 0.02,
    changeAmount: 0.12,
    logo: usdcLogo,
  },
  ANY: {
    price: 1.0,
    change: 0.1,
    changeAmount: 5,
    logo: unknownLogo,
  },
}

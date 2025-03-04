import { AccountWallet, PXE } from "@aztec/aztec.js"
import { AztecAddress, CompleteAddress } from "@aztec/circuits.js"
import { assert } from "ts-essentials"
import { daiLogo, ethLogo, unknownLogo, usdcLogo } from "src/assets"
import { getTestAccounts } from "src/utils"
import {
  TokenService,
  AccountStorage,
  BalanceStorage,
  NetworkStorage,
  AddressStorage,
} from "./index"
import { AccountState, Balances, Token } from "src/types"

export class AccountTokenService {
  private tokenService: TokenService
  private wallet: AccountWallet
  private pxe: PXE

  constructor(pxe: PXE, wallet: AccountWallet) {
    this.pxe = pxe
    this.wallet = wallet
    this.tokenService = new TokenService(pxe, wallet)
  }

  public getTokenService() {
    return this.tokenService
  }

  public async addToken(address: string, name: string, symbol: string, decimals: number) {
    console.log("[AccountTokenService] Adding token to account...")
    const isValid = await this.isValidTokenContract(address)
    assert(isValid, "Invalid token contract")

    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    currentAccount.tokens.push(address)
    AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)

    this.tokenService.addToken({
      address,
      name,
      symbol,
      decimals,
    })
  }

  public async removeToken(tokenAddress: string): Promise<void> {
    console.log("removeToken...")
    await AccountStorage.removeToken(tokenAddress.toLowerCase())
  }

  public getCurrentAccountTokens(): Token[] {
    console.log("getCurrentAccountTokens...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    const tokens = this.tokenService.getTokens()
    console.log("tokens in getCurrentAccountTokens: ", tokens)
    const currentAccountTokens = tokens.filter((token) =>
      currentAccount.tokens.includes(token.address),
    )
    console.log("currentAccountTokens in getCurrentAccountTokens: ", currentAccountTokens)

    return currentAccountTokens
  }

  public async getAccountBalances(signal: AbortSignal) {
    console.log("[accountTokenService.getBalances]...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    console.log(
      "[accountTokenService.getBalances] currentAccount: ",
      currentAccount.completeAddress,
    )

    const compAddress = await CompleteAddress.fromString(currentAccount.completeAddress)
    console.log("[accountTokenService.getBalances] address: ", compAddress.address.toString())

    const balances = await this.tokenService.getBalances(
      compAddress.address,
      currentAccount.tokens,
      signal,
      this.wallet,
    )

    if (!balances) {
      console.log("No balances found in getAccountBalances")
      return
    }

    for (const [token, balance] of Object.entries(balances)) {
      BalanceStorage.updateBalance(currentAccount.completeAddress, token, balance)
    }

    return balances
  }

  public async getAccountBalancesFromLocalStorage() {
    console.log("[accountTokenService.getBalancesFromLocalStorage]...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    const balances: Balances = {}

    currentAccount.tokens.forEach((token) => {
      const balance = BalanceStorage.getBalance(currentAccount.completeAddress, token)
      if (balance) {
        balances[token] = balance
      }
    })

    console.log("[accountTokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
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

    const testAcc = (await getTestAccounts(this.pxe))[0]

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
                this.tokenService.addToken({
                  address,
                  name: asset.name,
                  symbol: asset.symbol,
                  decimals: asset.decimals,
                })
                await this.getFaucet(currentAccount, address, asset.amount, true, testAcc)
                await this.addToken(address, asset.name, asset.symbol, asset.decimals)
              }
            },
          )

          await Promise.all(tokenPromises)
        }
      } else {
        // Deploy tokens
        const deployPromises = faucetAssets.map(async (asset) => {
          const { address } = await this.tokenService.setupToken(testAcc, {
            name: asset.name,
            symbol: asset.symbol,
            decimals: asset.decimals,
            address: AztecAddress.ZERO.toString(),
          })
          await this.getFaucet(currentAccount, address.toString(), asset.amount, false, testAcc)
          await this.addToken(address.toString(), asset.name, asset.symbol, asset.decimals)
        })

        await Promise.all(deployPromises)
      }
    } else {
      const faucetPromises = tokens.map(async (token, i) => {
        console.log("token in deployAndFaucet: ", token)
        await this.getFaucet(currentAccount, token.address, faucetAssets[i].amount, true, testAcc)
        await this.addToken(
          token.address,
          faucetAssets[i].name,
          faucetAssets[i].symbol,
          faucetAssets[i].decimals,
        )
      })

      await Promise.all(faucetPromises)
    }
  }

  public async getFaucet(
    account: AccountState,
    address: string,
    amount: string,
    skipMint: boolean,
    wallet: AccountWallet,
  ) {
    const currentAcc = (await CompleteAddress.fromString(account.completeAddress)).address

    if (!skipMint) {
      await Promise.all([
        this.tokenService.mintToken(wallet, address, amount, true),
        this.tokenService.mintToken(wallet, address, amount, false),
      ])
    }

    // Run both token transfers concurrently
    const getTokenPromises = []

    // temp measure to skip public token transfers on devnet
    if (!NetworkStorage.isProd()) {
      getTokenPromises.push(
        this.tokenService.sendToken(
          AztecAddress.fromString(address),
          currentAcc,
          amount,
          true,
          wallet,
        ),
      )
    }

    getTokenPromises.push(
      this.tokenService.sendToken(
        AztecAddress.fromString(address),
        currentAcc,
        amount,
        false,
        wallet,
      ),
    )

    await Promise.all(getTokenPromises)
  }

  public async isValidTokenContract(address: string) {
    const testAcc = (await getTestAccounts(this.pxe))[0]

    try {
      const { TokenContract } = await import("@aztec/noir-contracts.js/Token")
      const tokenContract = await TokenContract.at(AztecAddress.fromString(address), testAcc)
      return (await this.pxe.getContractMetadata(tokenContract.address)).isContractPubliclyDeployed
    } catch (e) {
      return false
    }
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

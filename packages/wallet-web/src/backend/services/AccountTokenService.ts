import { AccountWallet, PXE } from "@aztec/aztec.js"
import { AztecAddress, CompleteAddress } from "@aztec/circuits.js"
import { daiLogo, ethLogo, usdcLogo } from "src/assets"
import { getTestAccounts } from "src/utils"
import { AccountStorage } from "./AccountStorage"
import { TokenService } from "./TokenService"
import { assert } from "ts-essentials"
import { AccountState, Balance, Balances, Token } from "src/types"
import { AddressGetter } from "src/utils/AddressGetter"

const BALANCE_STORAGE_KEY = "obsidion_balances_"

type SerializedBalance = { privateBalance: string; publicBalance: string }

export class BalanceStorage {
  private static loadBalances(accountCompleteAddress: string) {
    const balances = localStorage.getItem(BALANCE_STORAGE_KEY + accountCompleteAddress)

    if (balances) {
      const parsedBalances: { [key: string]: SerializedBalance } = JSON.parse(balances)
      // Convert serialized balances back to BigInt
      return new Map<string, Balance>(
        Object.entries(parsedBalances).map(([token, serializedBalance]) => [
          token,
          {
            privateBalance: Number(serializedBalance.privateBalance),
            publicBalance: Number(serializedBalance.publicBalance),
          },
        ]),
      )
    }
  }

  private static saveBalances(accountCompleteAddress: string, balances: Map<string, Balance>) {
    // Convert BigInt balances to strings for serialization
    const serializedBalances: { [key: string]: SerializedBalance } = Object.fromEntries(
      Array.from(balances.entries()).map(([token, balance]) => [
        token,
        {
          privateBalance: balance.privateBalance.toString(),
          publicBalance: balance.publicBalance.toString(),
        },
      ]),
    )
    localStorage.setItem(
      BALANCE_STORAGE_KEY + accountCompleteAddress,
      JSON.stringify(serializedBalances),
    )
  }

  public static updateBalance(accountCompleteAddress: string, token: string, balance: Balance) {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()
    balances.set(token, balance)
    this.saveBalances(accountCompleteAddress, balances)
  }

  public static removeBalance(accountCompleteAddress: string, token: string) {
    const balances = this.loadBalances(accountCompleteAddress)
    if (!balances) {
      throw new Error("No balances found")
    }
    balances.delete(token)
    this.saveBalances(accountCompleteAddress, balances)
  }

  public static getBalance(accountCompleteAddress: string, token: string): Balance | undefined {
    const balances = this.loadBalances(accountCompleteAddress) ?? new Map<string, Balance>()
    return balances.get(token)
  }
}

export class AccountTokenService {
  private tokenService: TokenService

  constructor(private pxe: PXE, wallet: AccountWallet) {
    this.pxe = pxe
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

  public removeToken(tokenAddress: string) {
    console.log("removeToken...")
    // const currentAccount = AccountStorage.getCurrentAccount()
    // assert(currentAccount, "No account selected")
    // console.log("currentAccount.tokens in removeToken: ", currentAccount.tokens)
    // // remove the token from the account
    // // normalize addresses for comparison
    // const normalizedTokenAddress = tokenAddress.toLowerCase()
    // currentAccount.tokens = currentAccount.tokens.filter(
    //   (token) => token.toLowerCase() !== normalizedTokenAddress,
    // )

    // console.log("currentAccount.tokens in removeToken after filter: ", currentAccount.tokens)
    // AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
    AccountStorage.removeToken(tokenAddress.toLowerCase())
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

    // const balances: {
    // 	[address: string]: {
    // 		privateBalance: bigint;
    // 		publicBalance: bigint;
    // 	};
    // } = {};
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

    const id = currentAccount.tokens.length
    assert(id <= faucetAssets.length, "No more tokens to deploy")

    const tokens = this.tokenService.getTokens()
    console.log("tokens in deployAndFaucet: ", tokens)

    if (tokens.length === 0) {
      const addressGetter = new AddressGetter()
      if (addressGetter.getIsProd()) {
        // Fetch the address from the server
        const fetchedTokenAddresses = addressGetter.getTokenAddresses()
        console.log("fetchedTokenAddresses: ", fetchedTokenAddresses)
        if (fetchedTokenAddresses) {
          for (const [symbol, address] of Object.entries(fetchedTokenAddresses)) {
            const asset = faucetAssets.find((asset) => asset.symbol === symbol)
            if (asset) {
              this.tokenService.addToken({
                address,
                name: asset.name,
                symbol: asset.symbol,
                decimals: asset.decimals,
              })

              await this.getFaucet(currentAccount, address, asset.amount, true)
              await this.addToken(address, asset.name, asset.symbol, asset.decimals)
            }
          }
        }
      } else {
        const testAcc = (await getTestAccounts(this.pxe))[0]

        // Deploy tokens
        for (const asset of faucetAssets) {
          const { address } = await this.tokenService.setupToken(testAcc, {
            name: asset.name,
            symbol: asset.symbol,
            decimals: asset.decimals,
            address: AztecAddress.ZERO.toString(),
          })
          console.log("token address in deployAndFaucet: ", address.toString())
          await this.getFaucet(currentAccount, address.toString(), asset.amount, false)
          await this.addToken(address.toString(), asset.name, asset.symbol, asset.decimals)
        }
      }
    } else {
      for (let i = 0; i < tokens.length; i++) {
        await this.getFaucet(currentAccount, tokens[i].address, faucetAssets[i].amount, false)
        await this.addToken(
          tokens[i].address,
          faucetAssets[i].name,
          faucetAssets[i].symbol,
          faucetAssets[i].decimals,
        )
      }
    }
  }

  public async getFaucet(
    account: AccountState,
    address: string,
    amount: string,
    skipMint: boolean,
  ) {
    const testAcc = (await getTestAccounts(this.pxe))[0]
    const currentAcc = (await CompleteAddress.fromString(account.completeAddress)).address

    if (!skipMint) {
      await this.tokenService.mintToken(testAcc, address, amount, true)
      await this.tokenService.mintToken(testAcc, address, amount, false)
    }

    await this.tokenService.sendToken(
      AztecAddress.fromString(address),
      currentAcc,
      amount,
      true,
      testAcc,
    )
    await this.tokenService.sendToken(
      AztecAddress.fromString(address),
      currentAcc,
      amount,
      false,
      testAcc,
    )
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

const faucetAssets = [
  {
    name: "Ethereum",
    symbol: "ETH",
    decimals: 18,
    amount: "3",
  },
  // {
  //   name: "Dai Stablecoin",
  //   symbol: "DAI",
  //   decimals: 18,
  //   amount: "1000",
  // },
  // {
  //   name: "USD Coin",
  //   symbol: "USDC",
  //   decimals: 6,
  //   amount: "1000",
  // },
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
    logo: "",
  },
}

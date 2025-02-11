import { PXE } from "@aztec/aztec.js"
import { AztecAddress, CompleteAddress } from "@aztec/circuits.js"
import { daiLogo, ethLogo, usdcLogo } from "src/assets"
import { getTestAccounts } from "src/utils"
import { AccountStorage } from "./AccountStorage"
import { TokenService } from "./TokenService"
import { AddressGetter } from "src/utils/AddressGetter"
import { AccountState, Balance, Balances, Token } from "src/types"

const BALANCE_STORAGE_KEY = "obsidion_balances_"

type SerializedBalance = { privateBalance: string; publicBalance: string }

export class BalanceStorage {
  private balances: Map<string, Balance> = new Map()

  constructor(private accountAddress: string) {
    this.loadBalances()
  }

  private loadBalances() {
    const balances = localStorage.getItem(BALANCE_STORAGE_KEY + this.accountAddress)

    if (balances) {
      const parsedBalances: { [key: string]: SerializedBalance } = JSON.parse(balances)
      // Convert serialized balances back to BigInt
      this.balances = new Map<string, Balance>(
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

  private saveBalances() {
    // Convert BigInt balances to strings for serialization
    const serializedBalances: { [key: string]: SerializedBalance } = Object.fromEntries(
      Array.from(this.balances.entries()).map(([token, balance]) => [
        token,
        {
          privateBalance: balance.privateBalance.toString(),
          publicBalance: balance.publicBalance.toString(),
        },
      ]),
    )
    localStorage.setItem(
      BALANCE_STORAGE_KEY + this.accountAddress,
      JSON.stringify(serializedBalances),
    )
  }

  updateBalance(token: string, balance: Balance) {
    this.balances.set(token, balance)
    this.saveBalances()
  }

  removeBalance(token: string) {
    this.balances.delete(token)
    this.saveBalances()
  }

  getBalance(token: string): Balance | undefined {
    return this.balances.get(token)
  }
}

export class AccountTokenService {
  public balanceStorage: BalanceStorage
  constructor(
    public accountStorage: AccountStorage,
    public tokenService: TokenService,
    private pxe: PXE,
  ) {
    this.accountStorage = accountStorage
    this.tokenService = tokenService

    this.balanceStorage = new BalanceStorage(
      this.accountStorage.getCurrentAccount()?.completeAddress.toString() || "",
    )
  }

  async addToken(address: string, name: string, symbol: string, decimals: number) {
    const isValid = await this.isValidTokenContract(address)
    if (!isValid) {
      throw new Error("Invalid token contract")
    }

    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount) {
      throw new Error("No account selected")
    }
    currentAccount.tokens.push(address)
    this.tokenService.addToken({
      address,
      name,
      symbol,
      decimals,
    })
    this.accountStorage.saveAccounts()
  }

  removeToken(tokenAddress: string) {
    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount) {
      throw new Error("No account selected")
    }
    currentAccount.tokens = currentAccount.tokens.filter((token) => token !== tokenAddress)

    this.accountStorage.saveAccounts()
  }

  public getCurrentAccountTokens(): Token[] {
    console.log("getCurrentAccountTokens...")
    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount) {
      throw new Error("No account selected")
    }

    const tokens = this.tokenService.getTokens()
    console.log("tokens in getCurrentAccountTokens: ", tokens)
    const currentAccoountTokens = tokens.filter((token) =>
      currentAccount.tokens.includes(token.address),
    )
    console.log("currentAccoountTokens in getCurrentAccountTokens: ", currentAccoountTokens)

    return currentAccoountTokens
  }

  async getAccountBalances() {
    console.log("[accountTokenService.getBalances]...")
    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount) {
      throw new Error("No account selected")
    }

    console.log(
      "[accountTokenService.getBalances] currentAccount: ",
      currentAccount.completeAddress.toString(),
    )

    const compAddress = await CompleteAddress.fromString(currentAccount.completeAddress)
    console.log("[accountTokenService.getBalances] address: ", compAddress.address.toString())

    const balances = await this.tokenService.getBalances(compAddress.address, currentAccount.tokens)
    for (const [token, balance] of Object.entries(balances)) {
      this.balanceStorage.updateBalance(token, balance)
    }

    return balances
  }

  async getAccountBalancesFromLocalStorage() {
    console.log("[accountTokenService.getBalancesFromLocalStorage]...")
    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount) {
      throw new Error("No account selected")
    }
    // const balances: {
    // 	[address: string]: {
    // 		privateBalance: bigint;
    // 		publicBalance: bigint;
    // 	};
    // } = {};
    const balances: Balances = {}

    currentAccount.tokens.forEach((token) => {
      const balance = this.balanceStorage.getBalance(token)
      if (balance) {
        balances[token] = balance
      }
    })

    console.log("[accountTokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
  }

  async deployAndFaucet() {
    console.log("deployAndFaucet...")
    const currentAccount = this.accountStorage.getCurrentAccount()
    if (!currentAccount) {
      throw new Error("No account selected")
    }

    const id = currentAccount.tokens.length
    if (id >= faucetAssets.length) {
      throw new Error("No more tokens to deploy")
    }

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

  async getFaucet(account: AccountState, address: string, amount: string, skipMint: boolean) {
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

  async isValidTokenContract(address: string) {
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
    logo: "",
  },
}

import {
  AccountWallet,
  Fr,
  AztecAddress,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
  FeeJuicePaymentMethod,
} from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { PXE } from "@aztec/circuit-types"
import { getTestAccounts } from "src/utils/testAccounts.js"
import { TransactionService } from "./TransactionService.js"
import { formatUnits, parseUnits } from "viem"
import { Balances } from "src/utils/types.js"
import { GasSettings } from "@aztec/circuits.js"
import { FeeService } from "./FeeService.js"

export type Token = {
  address: string
  name: string
  symbol: string
  decimals: number
}

// TODO: add bridge service...?
// TODO: recieve txs and token add / balance updates should be done between obsidion accounts

const TOKENS_LOCAL_STORAGE_KEY = "obsidion_tokens"
export class TokenService {
  private currentWallet: AccountWallet | null = null
  private obsidionWallet: AccountWallet | null = null
  private tokens: Map<string, Token> = new Map()

  constructor(
    private pxe: PXE,
    wallet: AccountWallet,
    private transactionService?: TransactionService,
  ) {
    this.currentWallet = wallet
    this.loadTokensFromLocalStorage()
    this.ensureUniqueTokens()
  }

  public setObsidionWallet(wallet: AccountWallet) {
    this.obsidionWallet = wallet
  }

  private getObsidionWallet(): AccountWallet {
    if (!this.obsidionWallet) {
      throw new Error("Obsidion wallet not set. Please set it using setObsidionWallet first.")
    }
    return this.obsidionWallet
  }

  private saveTokensToLocalStorage() {
    console.log("Saving tokens to localStorage:", this.tokens)
    if (this.tokens) {
      // Convert the Map to an array of [key, value] pairs
      const tokensArray = Array.from(this.tokens.entries())
      localStorage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(tokensArray))
    } else {
      // Handle the case where tokens is null
      localStorage.removeItem(TOKENS_LOCAL_STORAGE_KEY)
    }
  }

  private loadTokensFromLocalStorage() {
    try {
      const storedTokens = localStorage.getItem(TOKENS_LOCAL_STORAGE_KEY)
      if (storedTokens) {
        const tokensArray: [string, Token][] = JSON.parse(storedTokens)
        this.tokens = new Map(tokensArray)
      }
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
      this.tokens = new Map<string, Token>()
    }
  }

  private loadFPCinfoFromLocalStorage() {
    const feeJuiceAddress = localStorage.getItem("feeJuiceAddress")
    const portalAddress = localStorage.getItem("portalAddress")
    const fpcContract = localStorage.getItem("fpcContract")
    const obsidionAccount = localStorage.getItem("obsidionAccount")
    const obsidianAddress = localStorage.getItem("obsidianAddress")

    return { feeJuiceAddress, portalAddress, fpcContract, obsidionAccount, obsidianAddress }
  }

  public addToken(token: Token) {
    if (!token.name) {
      throw new Error("Token name is required")
    }
    const existingTokenIndex = this.tokens.has(token.address)
    if (!existingTokenIndex) {
      this.tokens.set(token.address, token)
    } else {
      // Update the existing token if needed
      this.tokens.set(token.address, token)
    }
    this.saveTokensToLocalStorage()
  }

  public removeToken(tokenAddress: string) {
    this.tokens.delete(tokenAddress)
    this.saveTokensToLocalStorage()
  }

  // TODO: is it effective?
  private ensureUniqueTokens() {
    const uniqueTokens = Array.from(this.tokens.values())

    if (uniqueTokens.length !== this.tokens.size) {
      this.tokens = new Map(uniqueTokens.map((token) => [token.address, token]))
      this.saveTokensToLocalStorage()
    }
  }

  async setupToken(
    wallet: AccountWallet,
    token: Token,
  ): Promise<{ contract: TokenContract; address: AztecAddress }> {
    console.log("Checking account state...")
    const accountAddress = wallet.getAddress()
    console.log("Account address:", accountAddress.toString())

    if (!token.name) {
      throw new Error("Token name is required")
    }
    const address = AztecAddress.fromString(token.address)
    const isRegistered = await this.pxe.isContractPubliclyDeployed(address)
    if (isRegistered) {
      const contract = await TokenContract.at(address, wallet)
      return { contract, address }
    }

    // If the contract doesn't exist, deploy a new one
    console.log(`Deploying new token contract for ${token.name} (${token.symbol})`)
    console.log("Wallet address:", wallet.getAddress().toString())

    try {
      console.log("Creating deploy object...")
      const deploy = TokenContract.deploy(
        wallet,
        wallet.getAddress(),
        token.name,
        token.symbol,
        token.decimals,
      )
      console.log("Deploy object created successfully")

      console.log("Creating deploy options...")
      const deployOpts = {
        contractAddressSalt: new Fr(BigInt(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER))),
        universalDeploy: true,
      }
      console.log("Deploy options created:", deployOpts)

      console.log("Getting instance address...")
      const address = deploy.getInstance(deployOpts).address
      token.address = address.toString()
      console.log(`Instance address: ${address.toString()}`)

      let contract: TokenContract

      if (await this.pxe.isContractPubliclyDeployed(address)) {
        console.log(`Token contract at ${address.toString()} already deployed`)
        await this.registerContract(wallet, address)
        contract = await TokenContract.at(address, wallet)
      } else {
        console.log(`Deploying token contract at ${address.toString()}`)
        const tx = await deploy.send(deployOpts)
        console.log("Deploy transaction sent. Transaction hash:", await tx.getTxHash())
        console.log("Waiting for transaction to be mined...")
        contract = await tx.deployed({ timeout: 120 })
        console.log(`Token contract successfully deployed at ${address.toString()}`)

        // Register the contract after deployment
        await this.registerContract(wallet, address)
      }

      // this.registeredContracts.set(key, address.toString());
      this.addToken(token)
      this.saveTokensToLocalStorage()

      return { contract, address }
    } catch (error) {
      console.error(`Error deploying contract for ${token.name} (${token.symbol}):`, error)
      if (error instanceof Error) {
        console.error("Error name:", error.name)
        console.error("Error message:", error.message)
        console.error("Error stack:", error.stack)
      }
      if (typeof error === "object" && error !== null) {
        console.error("Error details:", JSON.stringify(error, null, 2))
      }
      if (error instanceof Error && "response" in error) {
        console.error("Error response:", (error as any).response)
      }
      throw error
    }
  }

  // TODO: Import Token should call this method in case the added token is unknown.
  private async registerContract(wallet: AccountWallet, address: AztecAddress) {
    try {
      const contractInstance = await TokenContract.at(address, wallet)

      await this.pxe.registerContract({
        instance: contractInstance.instance,
        artifact: contractInstance.artifact,
      })

      console.log(`Successfully registered contract at ${address.toString()}`)
    } catch (error) {
      console.error(`Failed to register contract at ${address.toString()}:`, error)
      throw error
    }
  }

  async getBalances(userAddress: AztecAddress, tokenAddresses: string[]): Promise<Balances> {
    console.log("[tokenService.getBalances]...")
    if (!this.currentWallet) {
      throw new Error("No wallet set. Please call setupTokens first.")
    }

    const balances: Balances = {}
    for (const address of tokenAddresses) {
      console.log("[tokenService.getBalances] address: ", address)
      if (address && this.tokens.has(address)) {
        const token = this.tokens.get(address)!
        console.log("[tokenService.getBalances] token: ", token)
        const tokenContract = await TokenContract.at(
          AztecAddress.fromString(token.address),
          this.currentWallet,
        )

        const randAccount = await getTestAccounts(this.pxe)

        console.log("[tokenService.getBalances] userAddress: ", userAddress.toString())

        let privateBalance = 0
        let publicBalance = 0

        try {
          const rawPrivateBalance = await tokenContract
            .withWallet(randAccount[0])
            .methods.balance_of_private(userAddress)
            .simulate()
          console.log("[tokenService.getBalances] rawPrivateBalance: ", rawPrivateBalance)

          privateBalance = Number(formatUnits(rawPrivateBalance, token.decimals))
        } catch (error) {
          console.error(`Error fetching private balance for token ${token.address}:`, error)
          privateBalance = 0
        }

        try {
          const rawPublicBalance = await tokenContract
            .withWallet(randAccount[0])
            .methods.balance_of_public(userAddress)
            .simulate()
          console.log("[tokenService.getBalances] rawPublicBalance: ", rawPublicBalance)

          publicBalance = Number(formatUnits(rawPublicBalance, token.decimals))
        } catch (error) {
          console.error(`Error fetching public balance for token ${token.address}:`, error)
          publicBalance = 0
        }

        balances[token.address] = { privateBalance, publicBalance }
      } else {
        balances[address] = { privateBalance: 0, publicBalance: 0 }
      }
    }

    return balances
  }

  async mintToken(wallet: AccountWallet, tokenAddress: string, amount: string, isPublic: boolean) {
    if (!wallet) {
      throw new Error("No wallet available. Please create an account first.")
    }

    try {
      const contract = await TokenContract.at(AztecAddress.fromString(tokenAddress), wallet)

      const mintAmount = this.parseAmount(amount, tokenAddress)

      let mintTx
      if (isPublic) {
        mintTx = contract.methods.mint_to_public(wallet.getAddress(), mintAmount).send()
      } else {
        mintTx = contract.methods
          .mint_to_private(wallet.getAddress(), wallet.getAddress(), mintAmount)
          .send()
      }

      await mintTx.wait()
      console.log(`Minted ${amount} tokens for contract at ${tokenAddress}`)
    } catch (error) {
      console.error("Error minting tokens:", error)
      throw error
    }
  }

  async sendToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    isPublic: boolean,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    if (!wallet) {
      throw new Error("No sender wallet available. Please create an account first.")
    }

    try {
      const contract = await TokenContract.at(tokenAddress, wallet)
      const sendAmount = this.parseAmount(amount, tokenAddress.toString())

      // Attempt to load fee payment settings
      let feeSettings = null
      try {
        const { feeJuiceAddress, portalAddress, fpcContract, obsidionAccount, obsidianAddress } =
          this.loadFPCinfoFromLocalStorage()

        const tokens = this.getTokens()
        const usdcToken = tokens.find(
          (token: Token) =>
            token.symbol.toUpperCase() === "USDC" || token.name.toUpperCase().includes("USD COIN"),
        )

        // Only set up fee settings if all required components are available
        //TODO: Setting fail here to just do normal transactions
        if (
          feeJuiceAddress &&
          portalAddress &&
          fpcContract &&
          obsidianAddress &&
          usdcToken &&
          5 > 7
        ) {
          const gasSettings = GasSettings.default({
            maxFeesPerGas: await wallet.getCurrentBaseFees(),
          })

          if (!this.obsidionWallet) {
            throw new Error("Obsidion wallet not set.")
          }

          const obsidionWallet = this.getObsidionWallet()

          if (isPublic) {
            feeSettings = {
              fee: {
                paymentMethod: new PublicFeePaymentMethod(
                  AztecAddress.fromString(usdcToken.address),
                  AztecAddress.fromString(fpcContract),
                  obsidionWallet,
                ),
                gasSettings,
              },
            }
          } else {
            feeSettings = {
              fee: {
                paymentMethod: new PrivateFeePaymentMethod(
                  AztecAddress.fromString(usdcToken.address),
                  AztecAddress.fromString(fpcContract),
                  obsidionWallet,
                  AztecAddress.fromString(obsidianAddress),
                ),
                gasSettings,
              },
            }
          }
        }
      } catch (error) {
        console.warn("Failed to initialize fee settings, proceeding without fees:", error)
      }

      // Send transaction with or without fee settings
      let sendTx

      const selfPay = new FeeJuicePaymentMethod(wallet.getAddress())

      if (isPublic) {
        console.log(
          "send public:",
          wallet.getAddress().toString(),
          recipient.toString(),
          sendAmount,
        )
        sendTx = contract.methods
          .transfer_in_public(wallet.getAddress(), recipient, sendAmount, 0)
          .send(feeSettings || { fee: { paymentMethod: selfPay } })
      } else {
        console.log(
          "send private:",
          wallet.getAddress().toString(),
          recipient.toString(),
          sendAmount,
        )
        sendTx = contract.methods
          .transfer_in_private(wallet.getAddress(), recipient, sendAmount, 0)
          .send(feeSettings || { fee: { paymentMethod: selfPay } })
      }

      return await sendTx.wait()

      // TODO: update the tx with tx service
    } catch (error) {
      console.error("Error sending tokens:", error)
      throw error
    }
  }

  async shieldToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    if (!wallet) {
      throw new Error("No wallet set. Please call setupTokens first.")
    }

    const tokenContract = await TokenContract.at(tokenAddress, wallet)

    // Convert the amount to a number, multiply by 1e9, then convert to BigInt
    const shieldAmount = this.parseAmount(amount, tokenAddress.toString())

    try {
      const shieldTx = tokenContract.methods.transfer_to_private(recipient, shieldAmount).send({})

      // TODO: save pending tx with tx service
      return await shieldTx.wait()
    } catch (error) {
      console.error("Error shielding tokens:", error)
      throw error
    }
  }

  async unshieldToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    if (!wallet) {
      throw new Error("No wallet set. Please call setupTokens first.")
    }

    try {
      const tokenContract = await TokenContract.at(tokenAddress, wallet)
      const unshieldAmount = this.parseAmount(amount, tokenAddress.toString())

      // Perform the unshield transaction
      const unshieldTx = tokenContract.methods
        .transfer_to_public(wallet.getAddress(), recipient, unshieldAmount, 0)
        .send({})

      // TODO: save pending tx with tx service
      return await unshieldTx.wait()
      // TODO: update tx with tx service
    } catch (error) {
      console.error("Error unshielding tokens:", error)
      throw error
    }
  }

  resetTokens() {
    this.tokens.clear()
    this.currentWallet = null
    localStorage.removeItem(TOKENS_LOCAL_STORAGE_KEY)
  }

  public getTokens(): Token[] {
    return Array.from(this.tokens.values())
  }

  parseAmount(amount: string, address: string): Fr {
    const token = this.tokens.get(address)
    if (!token) {
      throw new Error("No token found for address: " + address)
    }

    if (token.decimals === 0) {
      console.log("decimals 0 for address: ", address)
      return new Fr(BigInt(amount))
    }
    return new Fr(parseUnits(amount.toString(), token.decimals))
  }
}

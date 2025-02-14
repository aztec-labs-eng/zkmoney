import {
  AccountWallet,
  Fr,
  AztecAddress,
  FeeJuicePaymentMethod,
  SendMethodOptions,
  NoFeePaymentMethod,
} from "@aztec/aztec.js"
import { type TokenContract } from "@aztec/noir-contracts.js/Token"
import { PXE } from "@aztec/circuit-types"
import { getTestAccounts } from "src/utils/testAccounts.js"
import { formatUnits, parseUnits } from "viem"
import { Balances, Token } from "src/types"
import { GasSettings } from "@aztec/circuits.js"
import { getPaymentOptions } from "src/utils/paymentOptions.js"
import { AddressGetter } from "src/utils/AddressGetter.js"
import { assert } from "ts-essentials"

// TODO: add bridge service...?
// TODO: recieve txs and token add / balance updates should be done between obsidion accounts

const TOKENS_LOCAL_STORAGE_KEY = "obsidion_tokens"
export class TokenService {
  constructor(private pxe: PXE, private currentWallet: AccountWallet) {
    this.pxe = pxe
    this.currentWallet = currentWallet
  }

  private async importTokenContract(address: AztecAddress) {
    // fetch the contract instance json from aztec-scan API
    const response = await fetch(
      `https://api.devnet.aztecscan.xyz/v1/temporary-api-key/l2/contract-instances/${address.toString()}`,
    )
    const contractInstance = await response.json()
    console.log("contractInstance", contractInstance)

    // fetch the constract class from the json
    const contractClass = contractInstance["contractClassId"]
    console.log("contractClass", contractClass)

    // fetch the contract class from the aztec-scan API
    const contractClassResponse = await fetch(
      `https://api.devnet.aztecscan.xyz/v1/temporary-api-key/l2/contract-classes/${contractClass}/versions/1`,
    )
    const contractClassInstance = await contractClassResponse.json()
    console.log("contractClassInstance", contractClassInstance)

    // check that the contract class is a token contract
    if (contractClassInstance["isToken"]) {
      
      // TODO: parse the contract class instance to a TokenContract
      
      // TODO: return the parsed TokenContract artifact
      // NOTE: noir-contracts.js/Token is NOT a token according to ARC-20 specs: https://hackmd.io/d-yPQICKTE-c9csiwrLL1Q?view
      return (await import("@aztec/noir-contracts.js/Token")).TokenContract
    }

    throw new Error("Contract is not a token contract")
  }

  private saveTokensToLocalStorage(tokens: Map<string, Token>) {
    console.log("Saving tokens to localStorage:", tokens)
    if (tokens) {
      // Convert the Map to an array of [key, value] pairs
      const tokensArray = Array.from(tokens.entries())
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
        return new Map(tokensArray)
      }
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
    }
    return new Map<string, Token>()
  }

  public addToken(token: Token) {
    const tokens = this.loadTokensFromLocalStorage() ?? new Map<string, Token>()
    assert(token.name, "Token name is required")
    const existingTokenIndex = tokens.has(token.address)
    if (!existingTokenIndex) {
      tokens.set(token.address, token)
    } else {
      // Update the existing token if needed
      tokens.set(token.address, token)
    }
    this.saveTokensToLocalStorage(this.ensureUniqueTokens(tokens))
  }

  public removeToken(tokenAddress: string) {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    tokens.delete(tokenAddress)
    this.saveTokensToLocalStorage(tokens)
  }

  // TODO: is it effective?
  private ensureUniqueTokens(tokens: Map<string, Token>) {
    const uniqueTokens = Array.from(tokens.values())

    if (uniqueTokens.length !== tokens.size) {
      tokens = new Map(uniqueTokens.map((token) => [token.address, token]))
    }
    return tokens
  }

  async setupToken(
    wallet: AccountWallet,
    token: Token,
  ): Promise<{ contract: TokenContract; address: AztecAddress }> {
    console.log("Checking account state...")
    const accountAddress = wallet.getAddress()
    console.log("Account address:", accountAddress.toString())

    assert(token.name, "Token name is required")
    const address = AztecAddress.fromString(token.address)
    const isRegistered = (await this.pxe.getContractMetadata(address)).isContractPubliclyDeployed
    const TokenContract = await this.importTokenContract(address)
    if (isRegistered) {
      const contract = await TokenContract.at(address, wallet)
      return { contract, address }
    }

    // If the contract doesn't exist, deploy a new one
    console.log(`Deploying new token contract for ${token.name} (${token.symbol})`)
    console.log("Wallet address:", wallet.getAddress().toString())
    const options = await getPaymentOptions(wallet)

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

      //retreive the fpc from local storage

      console.log("Creating deploy options...")
      const deployOpts = {
        contractAddressSalt: Fr.random(),
        universalDeploy: true,
        ...options,
      }
      console.log("Deploy options created:", deployOpts)

      console.log("Getting instance address...")
      const address = (await deploy.getInstance(deployOpts)).address
      token.address = address.toString()
      console.log(`Instance address: ${address.toString()}`)

      let contract: TokenContract

      if ((await this.pxe.getContractMetadata(address)).isContractPubliclyDeployed) {
        console.log(`Token contract at ${address.toString()} already deployed`)
        await this.registerContract(wallet, address)
        contract = await TokenContract.at(address, wallet)
      } else {
        console.log(`Deploying token contract at ${address.toString()}`)
        const tx = deploy.send(deployOpts)
        console.log("Deploy transaction sent. Transaction hash:", await tx.getTxHash())
        console.log("Waiting for transaction to be mined...")
        contract = await tx.deployed({ timeout: 120 })
        console.log(`Token contract successfully deployed at ${address.toString()}`)

        // Register the contract after deployment
        await this.registerContract(wallet, address)
      }

      // this.registeredContracts.set(key, address.toString());
      this.addToken(token)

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
      const TokenContract = await this.importTokenContract(address)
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

  public async getBalances(userAddress: AztecAddress, tokenAddresses: string[]): Promise<Balances> {
    console.log("[tokenService.getBalances]...")
    assert(this.pxe, "No pxe set. Please call setupTokens first.")

    
    const balances: Balances = {}
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    for (const address of tokenAddresses) {
      const TokenContract = await this.importTokenContract(AztecAddress.fromString(address))
      console.log("[tokenService.getBalances] address: ", address)
      if (address && tokens.has(address)) {
        const token = tokens.get(address)!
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

        balances[token.address] = {
          privateBalance: privateBalance,
          publicBalance: publicBalance,
        }
      } else {
        balances[address] = { privateBalance: 0, publicBalance: 0 }
      }
    }

    return balances
  }

  async mintToken(wallet: AccountWallet, tokenAddress: string, amount: string, isPublic: boolean) {
    assert(wallet, "No wallet available. Please create an account first.")

    try {
      const TokenContract = await this.importTokenContract(AztecAddress.fromString(tokenAddress))
      const contract = await TokenContract.at(AztecAddress.fromString(tokenAddress), wallet)

      const mintAmount = this.parseAmount(amount, tokenAddress)

      // const fpcAddress = new AddressGetter().getFpcAddress()
      // assert(fpcAddress, "FPC address not found")

      // const paymentMethod = new FeeJuicePaymentMethod(fpcAddress)
      const paymentMethod = new NoFeePaymentMethod()

      const gasSettings = GasSettings.default({
        maxFeesPerGas: await wallet.getCurrentBaseFees(),
      })

      const options: SendMethodOptions = {
        fee: { paymentMethod, gasSettings },
      }

      let mintTx
      if (isPublic) {
        mintTx = contract.methods.mint_to_public(wallet.getAddress(), mintAmount).send(options)
      } else {
        mintTx = contract.methods
          .mint_to_private(wallet.getAddress(), wallet.getAddress(), mintAmount)
          .send(options)
      }

      await mintTx.wait()
      console.log(`Minted ${amount} tokens for contract at ${tokenAddress}`)
    } catch (error) {
      console.error("Error minting tokens:", error)
      throw error
    }
  }

  public async sendToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    isPublic: boolean,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No sender wallet available. Please create an account first.")

    try {
      const TokenContract = await this.importTokenContract(tokenAddress)
      const contract = await TokenContract.at(tokenAddress, wallet)
      const sendAmount = this.parseAmount(amount, tokenAddress.toString())
      const options = await getPaymentOptions(wallet)

      // TODO: save pending tx with tx service
      let sendTx
      if (isPublic) {
        console.log(
          "send public:",
          wallet.getAddress().toString(),
          recipient.toString(),
          sendAmount,
        )

        sendTx = contract.methods
          .transfer_public_to_public(wallet.getAddress(), recipient, sendAmount, 0)
          .send(options)
      } else {
        console.log(
          "send private:",
          wallet.getAddress().toString(),
          recipient.toString(),
          sendAmount,
        )

        sendTx = contract.methods.transfer(recipient, sendAmount).send(options)
      }

      return await sendTx.wait()

      // TODO: update the tx with tx service
    } catch (error) {
      console.error("Error sending tokens:", error)
      throw error
    }
  }

  public async shieldToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No wallet set. Please call setupTokens first.")

    const TokenContract = await this.importTokenContract(tokenAddress)
    const tokenContract = await TokenContract.at(tokenAddress, wallet)
    const options = await getPaymentOptions(wallet)

    // Convert the amount to a number, multiply by 1e9, then convert to BigInt
    const shieldAmount = this.parseAmount(amount, tokenAddress.toString())

    try {
      const shieldTx = tokenContract.methods
        .transfer_to_private(recipient, shieldAmount)
        .send(options)

      // TODO: save pending tx with tx service
      return await shieldTx.wait()
    } catch (error) {
      console.error("Error shielding tokens:", error)
      throw error
    }
  }

  public async unshieldToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No wallet set. Please call setupTokens first.")

    try {
      const TokenContract = await this.importTokenContract(tokenAddress)
      const tokenContract = await TokenContract.at(tokenAddress, wallet)
      const unshieldAmount = this.parseAmount(amount, tokenAddress.toString())
      const options = await getPaymentOptions(wallet)

      // Perform the unshield transaction
      const unshieldTx = tokenContract.methods
        .transfer_to_public(wallet.getAddress(), recipient, unshieldAmount, 0)
        .send(options)

      // TODO: save pending tx with tx service
      return await unshieldTx.wait()
      // TODO: update tx with tx service
    } catch (error) {
      console.error("Error unshielding tokens:", error)
      throw error
    }
  }

  public resetTokens() {
    localStorage.removeItem(TOKENS_LOCAL_STORAGE_KEY)
  }

  public getTokens(): Token[] {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    return Array.from(tokens.values())
  }

  public parseAmount(amount: string, address: string): bigint {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    const token = tokens.get(address)
    assert(token, "No token found for address: " + address)

    if (token.decimals === 0) {
      console.log("decimals 0 for address: ", address)
      return BigInt(amount)
    }
    return parseUnits(amount.toString(), token.decimals)
  }
}

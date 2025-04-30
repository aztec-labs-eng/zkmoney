import { AccountWallet, Fr, AztecAddress, Contract, PXE, type AztecNode } from "@aztec/aztec.js"
import { formatUnits, parseUnits } from "viem"
import { compAddrToAztecAddr, getObsidionDeployer, getPaymentOptions } from "src/utils"
import { Balances, Token } from "src/types"
import { assert } from "ts-essentials"
import { AccountStorage, BalanceStorage } from "./storages"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { TokenStorage } from "./storages/TokenStorage"
import { EventEmitter } from "eventemitter3"
import { createAsyncTransaction, TokenTransactionResult, TESTNET_TIMEOUT } from "@obsidion/kernel"
export class TokenService extends EventEmitter {
  private isLoadingBalances = false

  constructor(
    public pxe: PXE,
    private node: AztecNode,
    private currentWallet: AccountWallet,
    private timeout?: number,
  ) {
    super()
    this.pxe = pxe
    this.node = node
    this.currentWallet = currentWallet
    this.timeout = timeout || TESTNET_TIMEOUT
  }

  public async getAccountBalances(signal: AbortSignal) {
    console.log("[tokenService.getAccountBalances]...")

    if (this.isLoadingBalances) {
      console.log("[tokenService.getAccountBalances] Skipping, already fetching balances")
      return
    }

    try {
      this.isLoadingBalances = true
      console.log("[tokenService.getAccountBalances]...")
      const currentAccount = AccountStorage.getCurrentAccount()
      assert(currentAccount, "No account selected")

      const address = await compAddrToAztecAddr(currentAccount.completeAddress)
      assert(
        address.equals(this.currentWallet.getAddress()),
        "Current account address does not match",
      )

      // Get all tokens instead of account tokens
      const allTokens = TokenStorage.getTokens()
      const tokenAddresses = allTokens.map(token => token.address)

      const balances = await this.getBalances(
        address,
        tokenAddresses,
        signal,
        this.currentWallet,
      )

      if (!balances) {
        console.log("No balances found in getAccountBalances")
        return
      }

      for (const [token, balance] of Object.entries(balances)) {
        BalanceStorage.updateBalance(currentAccount.completeAddress, token, balance)
      }

      console.log("[tokenService.getAccountBalances] balances: ", balances)

      return balances
    } finally {
      // Reset flag when done, whether successful or not
      this.isLoadingBalances = false
    }
  }

  public async getAccountBalancesFromLocalStorage() {
    console.log("[tokenService.getBalancesFromLocalStorage]...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    const balances: Balances = {}

    // Get all tokens instead of account tokens
    const allTokens = TokenStorage.getTokens()

    // Check balances for all tokens
    allTokens.forEach((token) => {
      const balance = BalanceStorage.getBalance(currentAccount.completeAddress, token.address)
      if (balance) {
        balances[token.address] = balance
      }
    })

    console.log("[tokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
  }

  public async deployToken(wallet: AccountWallet, token: Token): Promise<AztecAddress> {
    console.log(
      "[tokenService.deployToken]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token.name,
    )
    const TokenContract = (await import("@aztec/noir-contracts.js/Token")).TokenContract
    const options = await getPaymentOptions(this.pxe, true)

    try {
      const deploy = await TokenContract.deploy(
              wallet,
              wallet.getAddress(),
              token.name,
              token.symbol,
              token.decimals,
      )
        .send({
              contractAddressSalt: Fr.random(),
              universalDeploy: true,
              ...options,
            })
        .wait({
              timeout: this.timeout,
            })
            
      token.address = deploy.contract.address.toString()
            TokenStorage.addToken(token)
            
      return deploy.contract.address
    } catch (error) {
      console.error("Error deploying contract:", error)
      throw error
    }
  }

  public async getBalances(
    userAddress: AztecAddress,
    tokenAddresses: string[],
    signal: AbortSignal,
    wallet: AccountWallet,
  ): Promise<Balances | undefined> {
    console.log(
      "[tokenService.getBalances]...",
      "userAddress: ",
      userAddress.toString(),
      "tokenAddresses: ",
      tokenAddresses,
      "wallet: ",
      wallet?.getAddress().toString(),
    )
    assert(this.pxe, "No pxe set. Please call setupTokens first.")

    const balances: Balances = {}
    const tokens = TokenStorage.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")

    // Filter valid token addresses
    const validTokenAddresses = tokenAddresses.filter((address) => address && tokens.has(address))

    try {
      // Create an array of promises for all token balance fetches
      const balancePromises = validTokenAddresses.map(async (address) => {
        // Check if operation was aborted
        if (signal.aborted) {
          throw new Error("Operation aborted")
        }

        const token = tokens.get(address)!
        const tokenContract = await this.getTokenContract(
          AztecAddress.fromString(token.address),
          wallet,
        )

        // Fetch private and public balances concurrently
        const [privateBalanceResult, publicBalanceResult] = await Promise.all([
          // Private balance
          (async () => {
            if (signal.aborted) {
              throw new Error("Operation aborted")
            }

            try {
              const rawPrivateBalance = await tokenContract
                .withWallet(wallet)
                .methods.balance_of_private(userAddress)
                .simulate()
              console.log("[tokenService.getBalances] rawPrivateBalance: ", rawPrivateBalance)
              return Number(formatUnits(rawPrivateBalance, token.decimals))
            } catch (error) {
              console.error(`Error fetching private balance for token ${token.address}:`, error)
              return 0
            }
          })(),

          // Public balance

          (async () => {
            if (signal.aborted) {
              throw new Error("Operation aborted")
            }

            // temp measure to skip public token balance fetching on devnet
            try {
              const testAccount = await getObsidionDeployer(this.pxe)
              const rawPublicBalance = await tokenContract
                .withWallet(testAccount)
                .methods.balance_of_public(userAddress)
                .simulate()
              console.log("[tokenService.getBalances] rawPublicBalance: ", rawPublicBalance)
              return Number(formatUnits(rawPublicBalance, token.decimals))
            } catch (error) {
              console.error(`Error fetching public balance for token ${token.address}:`, error)
              return 0
            }
          })(),
        ])

        return {
          address: token.address,
          balances: {
            privateBalance: privateBalanceResult,
            publicBalance: publicBalanceResult,
          },
        }
      })

      // Wait for all balance fetches to complete
      const results = await Promise.all(balancePromises)

      // Populate the balances object
      results.forEach((result) => {
        balances[result.address] = result.balances
      })

      // Add zero balances for invalid addresses
      tokenAddresses.forEach((address) => {
        if (!address || !tokens.has(address)) {
          balances[address] = { privateBalance: 0, publicBalance: 0 }
        }
      })

      return balances
    } catch (error) {
      if (signal.aborted) {
        console.log("Asset loading aborted in getBalances, TokenService")
        return undefined
      }
      console.error("Error fetching balances:", error)
      throw error
    }
  }

  async mintToken(token: Token, amount: string, isPublic: boolean, wallet: AccountWallet) {
    assert(wallet, "No wallet available. Please create an account first.")

    console.log(
      "[tokenService.mintToken]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token,
      "amount: ",
      amount,
      "isPublic: ",
      isPublic,
    )

    try {
      const contract = await this.getTokenContract(AztecAddress.fromString(token.address), wallet)
      const mintAmount = this.parseAmount(amount, token.address, token.decimals)

      const options = await getPaymentOptions(this.pxe, true)

      let mintTx
      if (isPublic) {
        mintTx = contract.methods.mint_to_public(wallet.getAddress(), mintAmount).send(options)
      } else {
        mintTx = contract.methods
          .mint_to_private(wallet.getAddress(), wallet.getAddress(), mintAmount)
          .send(options)
      }

      await mintTx.wait({
        timeout: this.timeout,
      })
      console.log(`Minted ${amount} tokens for contract at ${token.address}`)
    } catch (error) {
      console.error("Error minting tokens:", error)
      throw error
    }
  }

  public async sendToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    isPublic: boolean,
    sender?: AccountWallet,
  ): Promise<TokenTransactionResult> {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No sender wallet available. Please create an account first.")

    await this.pxe.registerSender(wallet.getAddress())
    
    this.emit("status", "initializing", 10)

    try {
      const tokenContract = await this.getTokenContract(
        AztecAddress.fromString(token.address),
        wallet,
      )
      const sendAmount = this.parseAmount(amount, token.address, token.decimals)
      const options = await getPaymentOptions(this.pxe, sender !== undefined)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)
            
            let sendTx
            if (isPublic) {
              console.log(
                "send public:",
                wallet.getAddress().toString(),
                "tokenAddress: ",
                token.address,
                "recipient: ",
                recipient.toString(),
                "sendAmount: ",
                sendAmount,
              )

              sendTx = tokenContract.methods
                .transfer_in_public(wallet.getAddress(), recipient, sendAmount, 0)
                .send(options)
            } else {
              console.log(
                "send private:",
                wallet.getAddress().toString(),
                "token: ",
                token,
                "recipient: ",
                recipient.toString(),
                "sendAmount: ",
                sendAmount,
              )

              sendTx = tokenContract.methods.transfer(recipient, sendAmount).send(options)
            }
            
            this.emit("status", "proving and sending", 60)
            
            const txHash = (await sendTx.getTxHash()).toString()
            
            return { tx: sendTx, txHash }
          } catch (error) {
            console.error("Error initializing send transaction:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash }) => {
          try {
            this.emit("status", "mining", 80)
            
            await tx.wait({
              timeout: this.timeout,
            })
            
            this.emit("status", "success", 100, txHash)
            
            return { txHash }
          } catch (error) {
            console.error("Error waiting for send transaction:", error)
            this.emit("status", "failed", 100, txHash)
            throw error
          }
        }
      )
    } catch (error) {
      console.error("Error sending tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  public async shieldToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ): Promise<TokenTransactionResult> {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No wallet set. Please call setupTokens first.")

    console.log(
      "[tokenService.send_to_private]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token,
      "recipient: ",
      recipient.toString(),
      "amount: ",
      amount,
    )
    
    this.emit("status", "initializing", 10)

    try {
      const tokenContract = await this.getTokenContract(
        AztecAddress.fromString(token.address),
        wallet,
      )
      const options = await getPaymentOptions(this.pxe, sender !== undefined)
      const shieldAmount = this.parseAmount(amount, token.address, token.decimals)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)
            
            const shieldTx = tokenContract.methods
              .transfer_to_private(recipient, shieldAmount)
              .send(options)
            
            this.emit("status", "proving and sending", 60)
            
            const txHash = (await shieldTx.getTxHash()).toString()
            
            return { tx: shieldTx, txHash }
          } catch (error) {
            console.error("Error initializing shield transaction:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash }) => {
          try {
            this.emit("status", "mining", 80)
            
            await tx.wait({
              timeout: this.timeout,
            })
            
            this.emit("status", "success", 100, txHash)
            
            return { txHash }
          } catch (error) {
            console.error("Error waiting for shield transaction:", error)
            this.emit("status", "failed", 100, txHash)
            throw error
          }
        }
      )
    } catch (error) {
      console.error("Error shielding tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  public async unshieldToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ): Promise<TokenTransactionResult> {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No wallet set. Please call setupTokens first.")

    console.log(
      "[tokenService.send_to_public]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token,
      "recipient: ",
      recipient.toString(),
      "amount: ",
      amount,
    )
    
    this.emit("status", "initializing", 10)

    try {
      const tokenContract = await this.getTokenContract(
        AztecAddress.fromString(token.address),
        wallet,
      )
      const unshieldAmount = this.parseAmount(amount, token.address, token.decimals)
      const options = await getPaymentOptions(this.pxe, sender !== undefined)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)
            
            const unshieldTx = tokenContract.methods
              .transfer_to_public(wallet.getAddress(), recipient, unshieldAmount, 0)
              .send(options)
            
            this.emit("status", "proving and sending", 60)
            
            const txHash = (await unshieldTx.getTxHash()).toString()
            
            return { tx: unshieldTx, txHash }
          } catch (error) {
            console.error("Error initializing unshield transaction:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash }) => {
          try {
            this.emit("status", "mining", 80)
            
            await tx.wait({
              timeout: this.timeout,
            })
            
            this.emit("status", "success", 100, txHash)
            
            return { txHash }
          } catch (error) {
            console.error("Error waiting for unshield transaction:", error)
            this.emit("status", "failed", 100, txHash)
            throw error
          }
        }
      )
    } catch (error) {
      console.error("Error unshielding tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  public parseAmount(amount: string, address: string, decimals: number): bigint {
    if (decimals === 0) {
      return BigInt(amount)
    }
    return parseUnits(amount.toString(), decimals)
  }

  private async importTokenContract(address: AztecAddress) {
    let tokenContractMetadata = await this.pxe.getContractMetadata(address)
    const instanceNotFound = !tokenContractMetadata.contractInstance
    if (instanceNotFound) {
      tokenContractMetadata.contractInstance = await this.node.getContract(address)
    }

    if (!tokenContractMetadata.contractInstance) {
      throw new Error("Token contract not found")
    }

    const tokenContractClass = await this.pxe.getContractClassMetadata(
      tokenContractMetadata.contractInstance.originalContractClassId,
      true,
    )
    if (!tokenContractClass.artifact) {
      // TODO: How to support multiple types of token contracts?
      tokenContractClass.artifact = TokenContract.artifact
    }

    if (instanceNotFound) {
      await this.pxe.registerContract({
        instance: tokenContractMetadata.contractInstance,
        artifact: tokenContractClass.artifact,
      })
    }

    return {
      instance: tokenContractMetadata.contractInstance,
      artifact: tokenContractClass.artifact,
    }
  }

  private async getTokenContract(address: AztecAddress, wallet: AccountWallet) {
    const { instance, artifact } = await this.importTokenContract(address)
    return await Contract.at(instance.address, artifact, wallet)
  }
}

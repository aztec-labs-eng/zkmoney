import { 
  AccountWallet, AztecAddress, Contract, PXE, Fr, 
  AztecNode, ContractArtifact,
  ContractBase,
  SendMethodOptions,
  deriveKeys
} from "@aztec/aztec.js";
import { formatUnits, parseUnits } from "viem";
import { 
  KernelAccountWalletWithKey, 
} from "../kernel/index.js";
import { createAsyncTransaction } from "../utils/helper.js";
import { simulatePublicCall } from "../utils/simulatePublic.js";
import { EventEmitter } from "eventemitter3";
import { ContractService } from "../artifacts/ContractService.js";
import { TokenContract, } from "../artifacts/Token.js";
import { TESTNET_TIMEOUT } from "../utils/constants.js";
import { readFieldCompressedString } from "@aztec/aztec.js";


// Constants for token class IDs
const AZTEC_TOKEN_CLASS_ID = "0x07cec63fc8993153bfd64b5a9005af4e80414788c5d25763474db5f516f97d06";
const NEMI_TOKEN_CLASS_ID = "0x0999624595ba735f3e76065cbf159c81ba6896933ffdc1c91568350000df810d";
const USDC_CLASS_ID = "0x0999624595ba735f3e76065cbf159c81ba6896933ffdc1c91568350000df810d";
const SIMPLE_TOKEN_CLASS_ID = "0x24ebbf58b999aad0b15a44b1f0f0cb394bf3e3e2fcdd27cdd3debd1f5ebfb2ea";

const EMAIL_REGISTRY_URL = "https://registry.obsidion.xyz/email"


export class TokenTransactionService extends EventEmitter {
  private userWallet: KernelAccountWalletWithKey | AccountWallet
  private contractService: ContractService | undefined
  private tokenAddress: AztecAddress | undefined
  private tokenType: string

  constructor(
    public pxe: PXE,
    public node: AztecNode,
    userWallet: KernelAccountWalletWithKey | AccountWallet,
    tokenType: string,
  ){
    super()
    this.userWallet = userWallet
    this.tokenType = tokenType
    this.pxe = pxe
    this.node = node

    try{
      this.contractService = ContractService.getInstance()

      if(this.contractService){
        this.contractService.registerContractWithName(this.tokenType).catch((error) => {
          console.error("Error registering token contract:", error)
        })
      }
    } catch (error) {
      console.error("Error getting ContractService instance:", error)
    }
  }

  public setContractService(contractService: ContractService){
    this.contractService = contractService
  }

  public async fetchContractFromService(): Promise<ContractBase>{
    // Try to get ContractService if we don't have it yet
    if(!this.contractService){
      try{
        this.contractService = ContractService.getInstance()
      } catch (error) {
        throw new Error("ContractService not available, cannot fetch contract")
      }
    }

    try{
      const contract = await this.contractService.getContractInstance(this.tokenType, this.userWallet)

        this.tokenAddress = contract.address

        console.log(`Fetched ${this.tokenType} contract at ${this.tokenAddress.toString()}`)
        return contract
      } catch (error) {
      console.error("Error fetching contract from ContractService:", error)
      throw error
    }
  }

  public async getTokenInstance(): Promise<TokenContract | undefined>{
    if(!this.tokenAddress){
      if(!this.contractService){
        try{
          this.contractService = ContractService.getInstance()
        } catch (error) {
          throw new Error("ContractService not available, cannot fetch contract")
        }
      }
      if(this.contractService){
        try{
          this.tokenAddress = await this.contractService.getContractAddress(this.tokenType)
          console.log(`Fetched ${this.tokenType} contract at ${this.tokenAddress.toString()}`)
          const artifact = await this.contractService.getArtifactForContract(this.tokenType)
          const tokenInstance = this.contractService.getContractInstanceWithArtifactandAddress(this.tokenAddress, this.userWallet, artifact)
          return tokenInstance
        } catch (error) {
          console.error("Error fetching token address from ContractService:", error)
          throw error
        }
      }
      if(!this.tokenAddress){
        throw new Error("Token address not found")
      }
      return undefined
    }

    if(this.contractService){
      try{
        const artifact = await this.contractService.getArtifactForContract(this.tokenType)
        return this.contractService.getContractInstanceWithArtifactandAddress(
          this.tokenAddress, 
          this.userWallet, 
          artifact
        )
      } catch (error) {
        console.error("Error fetching token address from ContractService:", error)
        throw error
      }
    } else {
      throw new Error("ContractService not available, cannot fetch contract")
    }
  }

  public async getTokenInstanceFromAddress(address: AztecAddress){
    const artifact = await this.contractService?.getArtifactForContract(this.tokenType)
    if(!artifact){
      throw new Error("Artifact not found")
    }
    return this.contractService?.getContractInstanceWithArtifactandAddress(address, this.userWallet, artifact)
  }

  public async getSupportedTokenClasses() {
    return {
      AZTEC_TOKEN: {
        CLASS_ID: AZTEC_TOKEN_CLASS_ID,
      },
      //this is the only artifact in the service atm
      NEMI_TOKEN: {
        CLASS_ID: NEMI_TOKEN_CLASS_ID,
      },
      USDC: {
        CLASS_ID: USDC_CLASS_ID,
      },
      SIMPLE_TOKEN: {
        CLASS_ID: SIMPLE_TOKEN_CLASS_ID,
      },
    };
  }


  public async deployToken(
    deployerWallet: KernelAccountWalletWithKey | AccountWallet,
    name: string,
    symbol: string,
    decimals: number,
    options?: SendMethodOptions
  ) {
    console.log(
      "[TokenTransactionService.deployToken]...",
      "wallet: ", deployerWallet.getAddress().toString(),
      "token: ", name
    );

    if(!this.contractService){
      throw new Error("ContractService not available, cannot deploy contract")
    }
    //fetch artifact for the type of token
    console.log("tokenType: ", this.tokenType)
    const supportedTokens = await this.getSupportedTokenClasses()
    const tokenClassID = supportedTokens[this.tokenType]?.CLASS_ID
    if (!tokenClassID) {
      throw new Error(`Token type '${this.tokenType}' not supported or has no CLASS_ID defined`)
    }
    console.log("tokenClassID: ", tokenClassID)
    const artifact = await this.contractService.getArtifactForClassId(tokenClassID)
    console.log("artifact fetched")

    // Set the artifact on the TokenContract class before using it
    //this is a hack to get the artifact to work, something to do with call stack size??
    TokenContract.artifact = artifact;

    const contract = TokenContract.deploy(
      deployerWallet,
      deployerWallet.getAddress(),
      name,
      symbol,
      decimals,
      artifact
    )

    const deployed = await contract.send(options).deployed({
      timeout: TESTNET_TIMEOUT
    })

    this.tokenAddress = deployed.address
    return deployed
  }

  /**
   * Convert a human-readable amount to the raw token amount based on decimals
   * @param amount The human-readable amount as a string
   * @param tokenAddress The token contract address
   * @param decimals The token's decimal places (optional - will be fetched if not provided)
   * @returns The parsed raw amount as a bigint
   */
  public async parseAmount(
    amount: string | number,
    tokenAddress: AztecAddress,
    decimals?: number
  ): Promise<bigint> {
    // If decimals not provided, fetch from token contract
    if (decimals === undefined) {
      decimals = await this.getTokenDecimals(tokenAddress);
    }

    try {
      // Convert from human-readable format to raw token units
      return parseUnits(amount.toString(), decimals);
    } catch (error) {
      console.error("Error parsing amount:", error);
      throw new Error(`Invalid amount format: ${amount}`);
    }
  }

  /**
   * Format a raw token amount to a human-readable string with proper decimals
   * @param amount The raw token amount (bigint or number)
   * @param tokenAddress The token contract address
   * @param decimals The token's decimal places (optional - will be fetched if not provided)
   * @returns The formatted amount as a string
   */
  public async formatAmount(
    amount: bigint | number,
    tokenAddress: AztecAddress,
    decimals?: number
  ): Promise<string> {
    // If decimals not provided, fetch from token contract
    if (decimals === undefined) {
      decimals = await this.getTokenDecimals(tokenAddress);
    }

    try {
      // Convert from raw token units to human-readable format
      return formatUnits(BigInt(amount), decimals);
    } catch (error) {
      console.error("Error formatting amount:", error);
      throw new Error(`Invalid amount format: ${amount}`);
    }
  }

  /**
   * Send tokens from one address to another with various privacy options
   * @param userWallet The wallet to send from
   * @param tokenAddress The token contract address
   * @param recipient The recipient address
   * @param amount The amount to send (will be parsed according to token decimals)
   * @param sourceView Whether the source is "public" or "private"
   * @param destinationView Whether the destination is "public" or "private"
   * @param options Send method options
   * @param useRawAmount If true, the amount is already in raw token units (no parsing needed)
   * @returns Async transaction with transaction hash
   */
  public async sendToken(
    userWallet: KernelAccountWalletWithKey | AccountWallet,
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: number | string,
    sourceView: "public" | "private",
    destinationView: "public" | "private",
    options?: SendMethodOptions,
    useRawAmount: boolean = false
  ) {
    if (Number(amount) <= 0) {
      throw new Error("Send amount must be greater than zero")
    }

    const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
    if (!tokenInstance) {
      throw new Error("Token instance not found")
    }

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(tokenAddress);
    
    // Parse the amount to raw token units if needed
    const rawAmount = useRawAmount 
      ? BigInt(amount) 
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals);

    try {
      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)

            let sendTx;
            
            // Determine the appropriate method based on source and destination
            if (sourceView === "public" && destinationView === "public") {
              console.log(
                "send public to public:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")"
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer_in_public(
                  userWallet.getAddress(),
                  recipient,
                  rawAmount,
                  0 // nonce
                )
                .send(options)
            } 
            else if (sourceView === "private" && destinationView === "private") {
              console.log(
                "send private to private:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")"
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer(
                  recipient, 
                  rawAmount
                )
                .send(options)
            } 
            else if (sourceView === "private" && destinationView === "public") {
              console.log(
                "send private to public:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")"
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer_to_public(
                  userWallet.getAddress(),
                  recipient,
                  rawAmount,
                  0 // nonce
                )
                .send(options)
            } 
            else if (sourceView === "public" && destinationView === "private") {
              console.log(
                "send public to private:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")"
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer_to_private(
                  recipient, 
                  rawAmount
                )
                .send(options)
            } 
            else {
              throw new Error("Invalid source or destination view")
            }

            this.emit("status", "proving and sending", 60)
            
            const txHash = (await sendTx.getTxHash()).toString()
            
            return { 
              tx: sendTx, 
              txHash, 
              amount: rawAmount, 
              humanReadableAmount: await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
              recipient 
            }
          } catch (error: unknown) {
            console.error("Error initializing send transaction:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, amount, humanReadableAmount, recipient }) => {
          try {
            // Mining step
            this.emit("status", "mining", 80)
            
            const receipt = await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })
            
            this.emit("status", "success", 100, txHash)
            
            return { 
              txHash, 
              receipt, 
              amount,
              humanReadableAmount,
              recipient: recipient.toString()
            }
          } catch (error) {
            console.error("Send transaction failed during wait:", error)
            this.emit("status", "failed", 100, txHash)
            throw new Error(error instanceof Error ? error.message : "Send transaction failed")
          }
        }
      )
    } catch (error) {
      console.error("Send transaction failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw new Error(error instanceof Error ? error.message : "Send transaction failed")
    }
  }

  /**
   * Mint tokens to a public address with proper decimal handling
   * @param userWallet The wallet to mint to
   * @param tokenAddress The token contract address
   * @param amount The amount to mint (human readable)
   * @param options Send method options
   * @param useRawAmount If true, the amount is already in raw token units (no parsing needed)
   * @returns Async transaction with transaction hash
   */
  public async mintTokensPublic(
    userWallet: KernelAccountWalletWithKey | AccountWallet,
    tokenAddress: AztecAddress,
    amount: number | string,
    options?: SendMethodOptions,
    useRawAmount: boolean = false
  ){
    const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
    if(!tokenInstance){
      throw new Error("Token instance not found")
    }

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(tokenAddress);
    
    // Parse the amount to raw token units if needed
    const rawAmount = useRawAmount 
      ? BigInt(amount) 
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals);

    try {
      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)
            const call = tokenInstance
              .withWallet(userWallet)
              .methods.mint_to_public(userWallet.getAddress(), rawAmount)
            
            // Emit proving status
            this.emit("status", "proving and sending", 60)
            
            const txResponse = call.send(options)
            
            // Get transaction hash immediately
            const txHash = (await txResponse.getTxHash()).toString()
            
            return { 
              tx: txResponse, 
              txHash, 
              amount: rawAmount,
              humanReadableAmount: await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals)
            }
          } catch (error: unknown) {
            console.error("Token minting initialization failed:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, amount, humanReadableAmount }) => {
          try {
            // Mining step
            this.emit("status", "mining", 80)
            
            const receipt = await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })
            
            this.emit("status", "success", 100, txHash)
            
            return { 
              txHash, 
              receipt, 
              amount,
              humanReadableAmount
            }
          } catch (error) {
            console.error("Token minting failed during wait:", error)
            this.emit("status", "failed", 100, txHash)
            throw new Error(error instanceof Error ? error.message : "Token minting failed")
          }
        }
      )
    } catch (error) {
      console.error("Token minting failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw new Error(error instanceof Error ? error.message : "Token minting failed")
    }
  }

  /**
   * Mint tokens to a private address with proper decimal handling
   * @param userWallet The wallet to mint to
   * @param tokenAddress The token contract address
   * @param amount The amount to mint (human readable)
   * @param options Send method options
   * @param useRawAmount If true, the amount is already in raw token units (no parsing needed)
   * @returns Async transaction with transaction hash
   */
  public async mintTokensPrivate(
    userWallet: KernelAccountWalletWithKey | AccountWallet,
    tokenAddress: AztecAddress,
    amount: number | string,
    options?: SendMethodOptions,
    useRawAmount: boolean = false
  ){
    const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
    if(!tokenInstance){
      throw new Error("Token instance not found")
    }

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(tokenAddress);
    
    // Parse the amount to raw token units if needed
    const rawAmount = useRawAmount 
      ? BigInt(amount) 
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals);

    try {
      return createAsyncTransaction(
        async () => {
          this.emit("status", "constructing", 40)
          const call = tokenInstance.methods.mint_to_private(userWallet.getAddress(), userWallet.getAddress(), rawAmount)
          this.emit("status", "proving and sending", 60)
          const txResponse = call.send(options)
          const txHash = (await txResponse.getTxHash()).toString()
          return { 
            tx: txResponse, 
            txHash, 
            amount: rawAmount,
            humanReadableAmount: await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals)
          }
        },
        async ({ tx, txHash, amount, humanReadableAmount }) => {
          this.emit("status", "mining", 80)
          const receipt = await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })
          this.emit("status", "success", 100, txHash)
          return { 
            txHash, 
            receipt, 
            amount,
            humanReadableAmount
          }
        }
      )
    } catch (error) {
      console.error("Token minting failed:", error)
      throw new Error(error instanceof Error ? error.message : "Token minting failed")
    }
  }

  //do not think this is needed here, can probs remove
  public async getTokenPrice(symbol: string){
    try {
      // First try to get from the email registry server
      try {
        const response = await fetch(`${EMAIL_REGISTRY_URL}/api/prices/prices`)

        if (response.ok) {
          const data = await response.json()
          console.log("Price data from server:", data)

          // The response should be { lastUpdated: number, prices: { ethereum: { usd: number, usd_24h_change: number } } }
          if (data && data.prices) {
            return data.prices
          }
        } else {
          console.log(`Server responded with status: ${response.status}`)
        }
        console.log("Could not fetch from email registry, falling back to CoinGecko")
      } catch (error) {
        console.warn("Error fetching from email registry:", error)
      }
    } catch (error) {
      console.error("Error fetching token prices:", error)
      return null
    }
  }

  public async importTokenContract(address: AztecAddress) {
    if (!this.contractService) {
      throw new Error("ContractService not available")
    }
    return await this.contractService.registerContractWithAddress(address)
  }


  public async fetchTokenInformation(tokenAddress: AztecAddress) {
    if (!this.pxe || !this.node || !this.userWallet) {
      throw new Error("PXE or Aztec Node or Kernel Account not initialized")
    }

    await this.importTokenContract(tokenAddress)

    // Execute all calls in parallel
    const [decodedName, decodedSymbol, parsedDecimals] = await Promise.all([
      this.getTokenName(tokenAddress),
      this.getTokenSymbol(tokenAddress),
      this.getTokenDecimals(tokenAddress),
    ])

    console.log("tokenName: ", decodedName)
    console.log("tokenSymbol: ", decodedSymbol)
    console.log("tokenDecimals: ", parsedDecimals)

    return {
      name: decodedName,
      symbol: decodedSymbol,
      decimals: parsedDecimals,
    }
  }

  /**
   * Helper method to get token name
   */
  private async getTokenName(tokenAddress: AztecAddress): Promise<string> {
    if (!this.contractService) {
      throw new Error("ContractService not available")
    }

    const artifact = await this.contractService.getArtifactForContract(this.tokenType)

    // Handle different wallet types
    if (this.userWallet instanceof KernelAccountWalletWithKey) {
      // For KernelAccountWalletWithKey, use simulatePublicCall
      const tokenNameFunctionSignature = "public_get_name()"
      const tokenNameFr = await simulatePublicCall(
        this.userWallet as KernelAccountWalletWithKey, 
        artifact, 
        tokenNameFunctionSignature,
        tokenAddress, 
        []
      )
      if (!tokenNameFr) throw new Error("Failed to get token name")
      const pretokenName = tokenNameFr[0][0]
      const tokenName = readFieldCompressedString(pretokenName)
      
      // Convert hex encoded string to normal characters if it's a hex string
      return tokenName
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
      try {
        // Use contract methods directly
        const tokenNameFr = await tokenInstance.methods.public_get_name().simulate()
        const tokenName = readFieldCompressedString(tokenNameFr)
        return tokenName
      } catch (error) {
        console.error("Error getting token name:", error)
        throw error
      }
    }
  }

  /**
   * Helper method to get token symbol
   */
  private async getTokenSymbol(tokenAddress: AztecAddress): Promise<string> {
    if (!this.contractService) {
      throw new Error("ContractService not available")
    }

    const artifact = await this.contractService.getArtifactForContract(this.tokenType)

    // Handle different wallet types
    if (this.userWallet instanceof KernelAccountWalletWithKey) {
      // For KernelAccountWalletWithKey, use simulatePublicCall
      const tokenSymbolFunctionSignature = "public_get_symbol()"
      const tokenSymbolFr = await simulatePublicCall(
        this.userWallet as KernelAccountWalletWithKey, 
        artifact, 
        tokenSymbolFunctionSignature,
        tokenAddress, 
        []
      )
      if (!tokenSymbolFr) throw new Error("Failed to get token symbol")
      const pretokenSymbol = tokenSymbolFr[0][0]
      const tokenSymbol = readFieldCompressedString(pretokenSymbol)
      // Convert hex encoded string to normal characters if it's a hex string
      return tokenSymbol
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
      try {
        // Use contract methods directly
        const tokenSymbolFr = await tokenInstance.methods.public_get_symbol().simulate()
        const tokenSymbol = readFieldCompressedString(tokenSymbolFr)  
        return tokenSymbol
      } catch (error) {
        console.error("Error getting token symbol:", error)
        throw error
      }
    }
  }

  /**
   * Helper method to get token decimals
   */
  private async getTokenDecimals(tokenAddress: AztecAddress): Promise<number> {
    if (!this.contractService) {
      throw new Error("ContractService not available")
    }

    const artifact = await this.contractService.getArtifactForContract(this.tokenType)

    // Handle different wallet types
    if (this.userWallet instanceof KernelAccountWalletWithKey) {
      // For KernelAccountWalletWithKey, use simulatePublicCall
      const tokenDecimalsFunctionSignature = "public_get_decimals()"
      const tokenDecimalsFr = await simulatePublicCall(
        this.userWallet as KernelAccountWalletWithKey, 
        artifact, 
        tokenDecimalsFunctionSignature,
        tokenAddress, 
        []
      )
      if (!tokenDecimalsFr) throw new Error("Failed to get token decimals")
      const tokenDecimals = tokenDecimalsFr.toString()
      return parseInt(tokenDecimals)
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
      try {
        // Use contract methods directly
        const tokenDecimals = await tokenInstance.methods.public_get_decimals().simulate()
        return parseInt(tokenDecimals)
      } catch (error) {
        console.error("Error getting token decimals:", error)
        throw error
      }
    }
  }

  public async getBalances(
    userWallet: KernelAccountWalletWithKey | AccountWallet,
    tokenAddresses: AztecAddress[]
  ){
    const tokenInstance = await this.getTokenInstance();
    if(!tokenInstance){
      throw new Error("Token instance not found");
    }
    
    try {
      // Call balance_of_public for each token address
      const balances: Fr[] = [];
      for (const tokenAddress of tokenAddresses) {
        try {
          // Use balance_of_public method which should be available on the token contract
          const balance = await tokenInstance.methods.balance_of_public(userWallet.getAddress()).simulate();
          balances.push(balance as Fr);
        } catch (error) {
          console.error(`Error getting balance for ${tokenAddress.toString()}:`, error);
          // Push zero as fallback
          balances.push(Fr.ZERO);
        }
      }
      return balances;
    } catch (error) {
      console.error("Error getting balances:", error);
      throw error;
    }
  }

  private async getTokenContract(address: AztecAddress, wallet: AccountWallet) {
    // Register the contract with the PXE
    await this.importTokenContract(address);
    
    if (!this.contractService) {
      throw new Error("ContractService not available");
    }
    
    try {
      // Get the contract instance directly from the node
      const contractInstance = await this.node.getContract(address);
      if (!contractInstance) {
        throw new Error(`Contract instance not found for ${address.toString()}`);
      }
      
      // Try to get an artifact based on token type
      const supportedTokens = await this.getSupportedTokenClasses();
      // Use a default token type as fallback
      const artifact = await this.contractService.getArtifactForClassId(
        supportedTokens.AZTEC_TOKEN.CLASS_ID
      );
      
      // Create contract instance with the address and artifact
      return await Contract.at(address, artifact, wallet);
    } catch (error) {
      console.error(`Error getting token contract at ${address.toString()}:`, error);
      throw error;
    }
  }
  
  /**
   * Get a raw public balance for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAddress The user address to check the balance for
   * @returns The raw public balance as a bigint
   */
  public async getPublicBalance(
    tokenAddress: AztecAddress,
    userAddress: AztecAddress
  ): Promise<bigint> {
    if (!this.pxe || !this.node || !this.userWallet) {
      throw new Error("PXE or Aztec Node or user wallet not initialized");
    }

    try {
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress);
      if (!tokenInstance) {
        throw new Error("Token instance not found");
      }

      // Check if the user wallet is KernelAccountWalletWithKey or regular AccountWallet
      if (this.userWallet instanceof KernelAccountWalletWithKey) {
        // For KernelAccountWalletWithKey, use simulatePublicCall
        const artifact = await this.contractService?.getArtifactForContract(this.tokenType);
        if (!artifact) {
          throw new Error("Artifact not found");
        }

        const args = [userAddress.toField()];
        const functionSignature = "balance_of_public((Field))";

        const rawPublicBalance = BigInt(
          (await simulatePublicCall(
            this.userWallet as KernelAccountWalletWithKey,
            artifact,
            functionSignature,
            tokenAddress,
            args
          )).toString()
        );

        return rawPublicBalance;
      } else {
        // For regular AccountWallet, use contract instance directly
        const rawPublicBalance = await tokenInstance.methods.balance_of_public(userAddress).simulate();
        return BigInt(rawPublicBalance.toString());
      }
    } catch (error) {
      console.error(`Error fetching public balance for token ${tokenAddress.toString()}:`, error);
      throw error;
    }
  }

  /**
   * Get a raw private balance for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAddress The user address to check the balance for
   * @returns The raw private balance as a bigint
   */
  public async getPrivateBalance(
    tokenAddress: AztecAddress,
    userAddress: AztecAddress
  ): Promise<bigint> {
    if (!this.pxe || !this.node || !this.userWallet) {
      throw new Error("PXE or Aztec Node or user wallet not initialized");
    }

    try {
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress);
      if (!tokenInstance) {
        throw new Error("Token instance not found");
      }

      try {
        // Different token contracts might use different method names
        let method = "balance_of_private";
        
        // Check if the method exists, if not try the alternate method name
        if (!tokenInstance.methods[method]) {
          method = "private_balance_of";
        }

        const rawPrivateBalance = await tokenInstance.methods[method](userAddress).simulate();
        return BigInt(rawPrivateBalance.toString());
      } catch (error) {
        console.error(`Error fetching private balance for token ${tokenAddress.toString()}:`, error);
        throw error;
      }
    } catch (error) {
      console.error(`Error getting token instance for ${tokenAddress.toString()}:`, error);
      throw error;
    }
  }

  /**
   * Get both public and private raw balances for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAddress The user address to check the balance for
   * @returns Object containing both raw public and private balances
   */
  public async getBalancesForAddress(
    tokenAddress: AztecAddress,
    userAddress: AztecAddress
  ): Promise<{ publicBalance: bigint; privateBalance: bigint }> {
    // Run balance requests in parallel for efficiency
    const [publicBalance, privateBalance] = await Promise.all([
      this.getPublicBalance(tokenAddress, userAddress),
      this.getPrivateBalance(tokenAddress, userAddress)
    ]);

    return {
      publicBalance,
      privateBalance
    };
  }
}
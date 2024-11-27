import { AccountWallet, Fr, AztecAddress } from "@aztec/aztec.js";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import { PXE } from "@aztec/circuit-types";
import { getTestAccounts } from "src/utils/testAccounts.js";
import { PendingShieldService } from "./PendingShieldService.js";
import { TransactionService } from "./TransactionService.js";

export type Token = {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
};

// TODO: add bridge service...?
// TODO: recieve txs and token add / balance updates should be done between obsidion accounts
export class TokenService {
  private currentWallet: AccountWallet | null = null;
  private tokens: Map<string, Token> = new Map();
  // private pendhinShieldService: PendingShieldService;

  constructor(
    private pxe: PXE, // private uiManager: UIManager,
    wallet: AccountWallet, // private accountService: AccountService,
    private transactionService: TransactionService
  ) {
    this.currentWallet = wallet;
    this.loadTokensFromLocalStorage();
    this.ensureUniqueTokens();

    //this.pendhinShieldService = new PendingShieldService(this.pxe);
  }

  private saveTokensToLocalStorage() {
    console.log("Saving tokens to localStorage:", this.tokens);
    if (this.tokens) {
      // Convert the Map to an array of [key, value] pairs
      const tokensArray = Array.from(this.tokens.entries());
      localStorage.setItem("tokens", JSON.stringify(tokensArray));
    } else {
      // Handle the case where tokens is null
      localStorage.removeItem("tokens");
    }
  }

  private loadTokensFromLocalStorage() {
    try {
      const storedTokens = localStorage.getItem("tokens");
      if (storedTokens) {
        const tokensArray: [string, Token][] = JSON.parse(storedTokens);
        this.tokens = new Map(tokensArray);
      }
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error);
      this.tokens = new Map<string, Token>();
    }
  }

  public addToken(token: Token) {
    if (!token.name) {
      throw new Error("Token name is required");
    }
    const existingTokenIndex = this.tokens.has(token.address);
    if (!existingTokenIndex) {
      this.tokens.set(token.address, token);
    } else {
      // Update the existing token if needed
      this.tokens.set(token.address, token);
    }
    this.saveTokensToLocalStorage();
  }

  public removeToken(tokenAddress: string) {
    this.tokens.delete(tokenAddress);
    this.saveTokensToLocalStorage();
  }

  // TODO: is it effective?
  private ensureUniqueTokens() {
    const uniqueTokens = Array.from(this.tokens.values());

    if (uniqueTokens.length !== this.tokens.size) {
      this.tokens = new Map(
        uniqueTokens.map((token) => [token.address, token])
      );
      this.saveTokensToLocalStorage();
    }
  }

  async setupToken(
    wallet: AccountWallet,
    token: Token
  ): Promise<{ contract: TokenContract; address: AztecAddress }> {
    console.log("Checking account state...");
    const accountAddress = wallet.getAddress();
    console.log("Account address:", accountAddress.toString());

    if (!token.name) {
      throw new Error("Token name is required");
    }
    const address = AztecAddress.fromString(token.address);
    const isRegistered = await this.pxe.isContractPubliclyDeployed(address);
    if (isRegistered) {
      const contract = await TokenContract.at(address, wallet);
      return { contract, address };
    }

    // If the contract doesn't exist, deploy a new one
    console.log(
      `Deploying new token contract for ${token.name} (${token.symbol})`
    );
    console.log("Wallet address:", wallet.getAddress().toString());

    try {
      console.log("Creating deploy object...");
      const deploy = TokenContract.deploy(
        wallet,
        wallet.getAddress(),
        token.name,
        token.symbol,
        token.decimals
      );
      console.log("Deploy object created successfully");

      console.log("Creating deploy options...");
      const deployOpts = {
        contractAddressSalt: new Fr(
          BigInt(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER))
        ),
        universalDeploy: true,
      };
      console.log("Deploy options created:", deployOpts);

      console.log("Getting instance address...");
      const address = deploy.getInstance(deployOpts).address;
      token.address = address.toString();
      console.log(`Instance address: ${address.toString()}`);

      let contract: TokenContract;

      if (await this.pxe.isContractPubliclyDeployed(address)) {
        console.log(`Token contract at ${address.toString()} already deployed`);
        await this.registerContract(wallet, address);
        contract = await TokenContract.at(address, wallet);
      } else {
        console.log(`Deploying token contract at ${address.toString()}`);
        const tx = await deploy.send(deployOpts);
        console.log(
          "Deploy transaction sent. Transaction hash:",
          await tx.getTxHash()
        );
        console.log("Waiting for transaction to be mined...");
        contract = await tx.deployed({ timeout: 120 });
        console.log(
          `Token contract successfully deployed at ${address.toString()}`
        );

        // Register the contract after deployment
        await this.registerContract(wallet, address);
      }

      // this.registeredContracts.set(key, address.toString());
      this.addToken(token);
      this.saveTokensToLocalStorage();

      return { contract, address };
    } catch (error) {
      console.error(
        `Error deploying contract for ${token.name} (${token.symbol}):`,
        error
      );
      if (error instanceof Error) {
        console.error("Error name:", error.name);
        console.error("Error message:", error.message);
        console.error("Error stack:", error.stack);
      }
      if (typeof error === "object" && error !== null) {
        console.error("Error details:", JSON.stringify(error, null, 2));
      }
      if (error instanceof Error && "response" in error) {
        console.error("Error response:", (error as any).response);
      }
      throw error;
    }
  }

  private async registerContract(wallet: AccountWallet, address: AztecAddress) {
    try {
      const contractInstance = await TokenContract.at(address, wallet);

      await this.pxe.registerContract({
        instance: contractInstance.instance,
        artifact: contractInstance.artifact,
      });

      console.log(`Successfully registered contract at ${address.toString()}`);
    } catch (error) {
      console.error(
        `Failed to register contract at ${address.toString()}:`,
        error
      );
      throw error;
    }
  }

  async getBalances(
    userAddress: AztecAddress,
    tokenAddresses: string[]
  ): Promise<{
    [address: string]: { privateBalance: bigint; publicBalance: bigint };
  }> {
    console.log("[tokenService.getBalances]...");
    if (!this.currentWallet) {
      throw new Error("No wallet set. Please call setupTokens first.");
    }

    const balances: {
      [address: string]: { privateBalance: bigint; publicBalance: bigint };
    } = {};
    for (const address of tokenAddresses) {
      console.log("[tokenService.getBalances] address: ", address);
      if (address && this.tokens.has(address)) {
        const token = this.tokens.get(address)!;
        console.log("[tokenService.getBalances] token: ", token);
        const tokenContract = await TokenContract.at(
          AztecAddress.fromString(token.address),
          this.currentWallet
        );

        const randAccount = await getTestAccounts(this.pxe);

        console.log(
          "[tokenService.getBalances] userAddress: ",
          userAddress.toString()
        );

        let privateBalance: bigint = 0n;
        let publicBalance: bigint = 0n;

        try {
          privateBalance = await tokenContract
            .withWallet(randAccount[0])
            .methods.balance_of_private(userAddress)
            .simulate();
          console.log(
            "[tokenService.getBalances] privateBalance: ",
            privateBalance
          );
        } catch (error) {
          console.error(
            `Error fetching private balance for token ${token.address}:`,
            error
          );
          privateBalance = 0n;
        }

        try {
          publicBalance = await tokenContract
            .withWallet(randAccount[0])
            .methods.balance_of_public(userAddress)
            .simulate();
          console.log(
            "[tokenService.getBalances] publicBalance: ",
            publicBalance
          );
        } catch (error) {
          console.error(
            `Error fetching public balance for token ${token.address}:`,
            error
          );
          publicBalance = 0n;
        }

        balances[token.address] = { privateBalance, publicBalance };
      } else {
        balances[address] = { privateBalance: 0n, publicBalance: 0n };
      }
    }

    return balances;
  }

  async mintToken(
    wallet: AccountWallet,
    tokenAddress: string,
    amount: string,
    isPublic: boolean
  ) {
    if (!wallet) {
      throw new Error("No wallet available. Please create an account first.");
    }

    // Check if amount is a valid number
    const parsedAmount = Number(amount);
    if (isNaN(parsedAmount)) {
      throw new Error("Invalid amount. Please provide a valid number.");
    }

    try {
      const contract = await TokenContract.at(
        AztecAddress.fromString(tokenAddress),
        wallet
      );

      // const mintAmount = new Fr(BigInt(parsedAmount * 1e9));
      const mintAmount = new Fr(Number(parsedAmount));

      let mintTx;
      if (isPublic) {
        mintTx = contract.methods
          .mint_public(wallet.getAddress(), mintAmount)
          .send();
      } else {
        mintTx = contract.methods
          .mint_to_private(wallet.getAddress(), mintAmount)
          .send();
      }

      await mintTx.wait();
      console.log(`Minted ${amount} tokens for contract at ${tokenAddress}`);
    } catch (error) {
      console.error("Error minting tokens:", error);
      throw error;
    }
  }

  async sendToken(
    recipient: AztecAddress,
    tokenAddress: string,
    amount: number,
    isPublic: boolean,
    sender?: AccountWallet
  ) {
    const wallet = sender ?? this.currentWallet;
    if (!wallet) {
      throw new Error(
        "No sender wallet available. Please create an account first."
      );
    }

    // Check if amount is a valid number
    const parsedAmount = amount;
    if (isNaN(parsedAmount)) {
      throw new Error("Invalid amount. Please provide a valid number.");
    }

    try {
      const contract = await TokenContract.at(
        AztecAddress.fromString(tokenAddress),
        wallet
      );
      // const sendAmount = new Fr(BigInt(parsedAmount * 1e9));
      const sendAmount = new Fr(Number(parsedAmount));

      // TODO: save pending tx with tx service
      let sendTx;
      if (isPublic) {
        sendTx = contract.methods
          .transfer_public(wallet.getAddress(), recipient, sendAmount, 0)
          .send();
      } else {
        sendTx = contract.methods.transfer(recipient, sendAmount).send();
      }

      return await sendTx.wait();

      // TODO: update the tx with tx service
    } catch (error) {
      console.error("Error sending tokens:", error);
      throw error;
    }
  }

  async shieldToken(token: string, amount: number, sender?: AccountWallet) {
    const wallet = sender ?? this.currentWallet;
    if (!wallet) {
      throw new Error("No wallet set. Please call setupTokens first.");
    }

    const tokenAddress = AztecAddress.fromString(token);
    const tokenContract = await TokenContract.at(tokenAddress, wallet);

    // Convert the amount to a number, multiply by 1e9, then convert to BigInt
    const shieldAmount = new Fr(BigInt(Math.round(amount * 1e9)));

    try {
      const shieldTx = tokenContract.methods
        .shield(wallet.getAddress(), shieldAmount, Fr.ZERO, 0)
        .send({});

      // TODO: save pending tx with tx service
      return await shieldTx.wait();
    } catch (error) {
      console.error("Error shielding tokens:", error);
      throw error;
    }
  }

  async unshieldToken(token: string, amount: number, sender?: AccountWallet) {
    const wallet = sender ?? this.currentWallet;
    if (!wallet) {
      throw new Error("No wallet set. Please call setupTokens first.");
    }

    // const tokenAddress = await this.getTokenAddress(token);
    const tokenAddress = AztecAddress.fromString(token);
    const tokenContract = await TokenContract.at(tokenAddress, wallet);

    // TODO: support decimals
    // const unshieldAmount = new Fr(BigInt(amount) * BigInt(1e9));
    const unshieldAmount = amount;

    try {
      // Perform the unshield transaction
      const unshieldTx = tokenContract.methods
        .transfer_to_public(
          wallet.getAddress(),
          wallet.getAddress(),
          unshieldAmount,
          0
        )
        .send({});

      // TODO: save pending tx with tx service
      return await unshieldTx.wait();
      // TODO: update tx with tx service
    } catch (error) {
      console.error("Error unshielding tokens:", error);
      throw error;
    }
  }

  resetTokens() {
    this.tokens.clear();
    this.currentWallet = null;
    localStorage.removeItem("tokens");
  }

  public getTokens(): Token[] {
    return Array.from(this.tokens.values());
  }
}

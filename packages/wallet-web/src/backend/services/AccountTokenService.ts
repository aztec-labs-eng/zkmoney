import { CompleteAddress, PXE } from "@aztec/aztec.js";
import { AztecAddress } from "@aztec/circuits.js";
import { daiLogo, ethLogo, usdcLogo } from "src/assets";
import { getTestAccounts } from "src/utils/testAccounts";
import { AccountState, AccountStorage } from "./AccountStorage";
import { Token, TokenService } from "./TokenService";
import { TokenContract } from "@aztec/noir-contracts.js";

const BALANCE_STORAGE_KEY = "balances_";

type SerializedBalance = { privateBalance: string; publicBalance: string };
type Balance = { privateBalance: bigint; publicBalance: bigint };

export class BalanceStorage {
  private balances: Map<string, Balance> = new Map();

  constructor(private accountAddress: string) {
    this.loadBalances();
  }

  private loadBalances() {
    const balances = localStorage.getItem(
      BALANCE_STORAGE_KEY + this.accountAddress
    );

    if (balances) {
      const parsedBalances: { [key: string]: SerializedBalance } =
        JSON.parse(balances);
      // Convert serialized balances back to BigInt
      this.balances = new Map<string, Balance>(
        Object.entries(parsedBalances).map(([token, serializedBalance]) => [
          token,
          {
            privateBalance: BigInt(serializedBalance.privateBalance),
            publicBalance: BigInt(serializedBalance.publicBalance),
          },
        ])
      );
    }
  }

  private saveBalances() {
    // Convert BigInt balances to strings for serialization
    const serializedBalances: { [key: string]: SerializedBalance } =
      Object.fromEntries(
        Array.from(this.balances.entries()).map(([token, balance]) => [
          token,
          {
            privateBalance: balance.privateBalance.toString(),
            publicBalance: balance.publicBalance.toString(),
          },
        ])
      );

    localStorage.setItem(
      BALANCE_STORAGE_KEY + this.accountAddress,
      JSON.stringify(serializedBalances)
    );
  }

  updateBalance(token: string, balance: Balance) {
    this.balances.set(token, balance);
    this.saveBalances();
  }

  removeBalance(token: string) {
    this.balances.delete(token);
    this.saveBalances();
  }

  getBalance(token: string): Balance | undefined {
    return this.balances.get(token);
  }
}

export class AccountTokenService {
  public balanceStorage: BalanceStorage;
  constructor(
    public accountStorage: AccountStorage,
    public tokenService: TokenService,
    private pxe: PXE
  ) {
    this.accountStorage = accountStorage;
    this.tokenService = tokenService;

    this.balanceStorage = new BalanceStorage(
      this.accountStorage.getCurrentAccount()?.address.toString() || ""
    );
  }

  async addToken(
    address: string,
    name: string,
    symbol: string,
    decimals: number
  ) {
    const isValid = await this.isValidTokenContract(address);
    if (!isValid) {
      throw new Error("Invalid token contract");
    }

    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    currentAccount.tokens.push(address);
    this.tokenService.addToken({ address, name, symbol, decimals });
    this.accountStorage.saveAccounts();
  }

  removeToken(tokenAddress: string) {
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    currentAccount.tokens = currentAccount.tokens.filter(
      (token) => token !== tokenAddress
    );

    this.accountStorage.saveAccounts();
  }

  public getCurrentAccountTokens(): Token[] {
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }

    const tokens = this.tokenService.getTokens();
    console.log("tokens in getCurrentAccountTokens: ", tokens);
    const currentAccoountTokens = tokens.filter((token) =>
      currentAccount.tokens.includes(token.address)
    );

    return currentAccoountTokens;
  }

  async getAccountBalances() {
    console.log("[accountTokenService.getBalances]...");
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }

    console.log(
      "[accountTokenService.getBalances] currentAccount: ",
      currentAccount.address.toString()
    );

    const compAddress = CompleteAddress.fromString(currentAccount.address);
    console.log(
      "[accountTokenService.getBalances] address: ",
      compAddress.address.toString()
    );

    const balances = await this.tokenService.getBalances(
      compAddress.address,
      currentAccount.tokens
    );

    for (const [token, balance] of Object.entries(balances)) {
      this.balanceStorage.updateBalance(token, balance);
    }

    return balances;
  }

  async getAccountBalancesFromLocalStorage() {
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }
    const balances: {
      [address: string]: {
        privateBalance: bigint;
        publicBalance: bigint;
      };
    } = {};

    currentAccount.tokens.forEach((token) => {
      const balance = this.balanceStorage.getBalance(token);
      if (balance) {
        balances[token] = balance;
      }
    });

    return balances;
  }

  async deployAndFaucet() {
    const currentAccount = this.accountStorage.getCurrentAccount();
    if (!currentAccount) {
      throw new Error("No account selected");
    }

    const id = currentAccount.tokens.length;
    if (id >= faucetAssets.length) {
      throw new Error("No more tokens to deploy");
    }

    const tokens = this.tokenService.getTokens();

    if (tokens.length === 0) {
      const testAcc = (await getTestAccounts(this.pxe))[0];
      for (const asset of faucetAssets) {
        const { address } = await this.tokenService.setupToken(testAcc, {
          name: asset.name,
          symbol: asset.symbol,
          decimals: asset.decimals,
          address: AztecAddress.ZERO.toString(),
        });

        await this.getFaucet(currentAccount, address.toString(), asset.amount);
        this.addToken(
          address.toString(),
          asset.name,
          asset.symbol,
          asset.decimals
        );
      }
    } else {
      for (let i = 0; i < tokens.length; i++) {
        await this.getFaucet(
          currentAccount,
          tokens[i].address,
          faucetAssets[i].amount
        );
      }
    }
  }

  async getFaucet(account: AccountState, address: string, amount: string) {
    const testAcc = (await getTestAccounts(this.pxe))[0];
    const currentAcc = CompleteAddress.fromString(account.address).address;
    await this.tokenService.mintToken(testAcc, address, amount, true);
    await this.tokenService.sendToken(
      currentAcc,
      address,
      Number(amount),
      true,
      testAcc
    );
    await this.tokenService.mintToken(testAcc, address, amount, false);
    await this.tokenService.sendToken(
      currentAcc,
      address,
      Number(amount),
      false,
      testAcc
    );
  }

  async isValidTokenContract(address: string) {
    const testAcc = (await getTestAccounts(this.pxe))[0];

    try {
      const token = await TokenContract.at(
        AztecAddress.fromString(address),
        testAcc
      );
      return this.pxe.isContractPubliclyDeployed(token.address);
    } catch (e) {
      return false;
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
];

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
};

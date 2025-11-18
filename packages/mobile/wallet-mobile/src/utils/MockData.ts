import { Account, Contact, Network, ObsidionWallet, Preferences, Token, Transaction } from "./types";

export const tokens: Token[] = [
  {
    name: "Ethereum",
    symbol: "ETH",
    logo: "https://assets.coingecko.com/coins/images/279/large/ethereum.png?1747033579",
    balances: {
      total: 0.35667,
      private: 0.35667,
      public: 0,
    },
    fiatValue: 7524.00,
    address: "0x0000000000000000000000000000000000000000",
  },
  {
    name: "DAI",
    symbol: "DAI",
    logo: "https://assets.coingecko.com/coins/images/9956/large/Badge_Dai.png?1696509996",
    balances: {
      total: 2224.00,
      private: 2224.00,
      public: 0,
    },
    fiatValue: 2224.00,
    address: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  },
  {
    name: "USD Coin",
    symbol: "USDC",
    logo: "https://assets.coingecko.com/coins/images/6319/large/usdc.png?1696506694",
    balances: {
      total: 10440.00,
      private: 0,
      public: 10440.00,
    },
    fiatValue: 10442.80,
    address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  },
  {
    name: "Aztec",
    symbol: "AZT",
    logo: require("@/assets/images/me/aztec.png"),
    balances: {
      total: 42069.00,
      private: 42069.00,
      public: 0.00,
    },
    fiatValue: 80000,
    address: "0x0000000000000000000000000000000000000001",
  },
]

//Placeholder
export const recentWallets: Contact[] = [
  {
    name: "Niall",
    email: "niall@obsidion.io",
    phone: "+353 87 123 4567",
    address: "0xaf7be05db7bde4685e5dd643bbb910c331bd5996",
    favourite: true,
  },
  {
    name: "Porco",
    email: "porco@obsidion.io",
    phone: "+353 87 123 4567",
    address: "0xaf7be05db7bde4685e5dd643bbb910c331bd5996",
    favourite: false,
  },
]

export const transactions: Transaction[] = [
  {
    type: "sent",
    recipient: "0x0000000000000000000000000000000000000011",
    amount: 7,
    currency: "USD",
    fiatAmount: 250.08,
    token: tokens[0],
    timestamp: "2021-01-01",
    network: "Ethereum",
    status: "completed",
  },
  {
    type: "received",
    amount: 5,
    sender: "0x0000000000000000000000000000000000000011",
    currency: "USD",
    fiatAmount: 20190.08,
    token: tokens[1],
    timestamp: "2021-01-01",
    network: "Ethereum",
    status: "completed",
  },
  {
    type: "sent",
    amount: 7,
    recipient: "0x0000000000000000000000000000000000000011",
    currency: "USD",
    fiatAmount: 250.08,
    token: tokens[2],
    timestamp: "2021-01-01",
    network: "Ethereum",
    status: "completed",
  },
]

export const preferences : Preferences = {
  fiatCurrency: "USD",
  fiatCurrencyIcon: "$",
  fiatCurrencyName: "United States Dollar",
}

export const account: Account = {
  name: "Account 1",
  icon: require("@/assets/images/me/obsidion-logo.png"),
  address: "0x0000000000000000000000000000000000000000",
  totalBalance: {
    total: 20190.08, // this will be the sum of the token balances
    private: 20190.08,
    public: 0,
  },
  transactions: transactions,
}

export const networks: Network[] = [
  {
    name: "Ethereum",
    icon: "https://assets.coingecko.com/coins/images/279/large/ethereum.png?1747033579",
    chainId: "1",
    networkFee: 0.15,
  },
  {
    name: "Aztec",
    icon: require("@/assets/images/me/aztec.png"),
    chainId: "42069",
    networkFee: 0.15,
  },
]

export const obsidionWallet: ObsidionWallet = {
  accounts: [account],
  preferences: preferences,
  addressBook: recentWallets,
  selectedNetwork: networks[1],
  networks: networks,
}





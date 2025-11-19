import { Account, Contact, Network, ObsidionWallet, Preferences, Token, Transaction } from "./types"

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
    fiatValue: 7524.0,
    address: "0x1bdfc1af2ff5050248ef240d3ec14dacb075c5f849deb6a92b2b5dff7bb4521c",
    decimals: 18,
  },
  {
    name: "DAI",
    symbol: "DAI",
    logo: "https://assets.coingecko.com/coins/images/9956/large/Badge_Dai.png?1696509996",
    balances: {
      total: 2224.0,
      private: 2224.0,
      public: 0,
    },
    fiatValue: 2224.0,
    address: "0x179ffabc2686693f6852eb8b0ef7a5c201759af8521e7696a8705a212b411e9c",
    decimals: 18,
  },
  {
    name: "USD Coin",
    symbol: "USDC",
    logo: "https://assets.coingecko.com/coins/images/6319/large/usdc.png?1696506694",
    balances: {
      total: 10440.0,
      private: 0,
      public: 10440.0,
    },
    fiatValue: 10442.8,
    address: "0x0bb58a5187afd1fcb18d19b714742ef4633ffe4fa94441c8adac33e22b847238",
    decimals: 6,
  },
  {
    name: "Aztec",
    symbol: "AZT",
    logo: { uri: "aztec" },
    balances: {
      total: 42069.0,
      private: 42069.0,
      public: 0.0,
    },
    fiatValue: 80000,
    address: "0x0000000000000000000000000000000000000001",
    decimals: 18,
  },
]

//Placeholder
export const recentWallets: Contact[] = [
  {
    name: "Niall",
    email: "niall@obsidion.io",
    phone: "+353 87 123 4567",
    address: "0x1dd712303e81139c9ad77f15cd3a88a87946c5f821b78350bb9238122d9fe997",
    favourite: true,
  },
  {
    name: "Porco",
    email: "porco@obsidion.io",
    phone: "+353 87 123 4567",
    address: "0x1479cb92088e36d957a903e63190b4df481379d0ed2cb9ceeee9359132d44f46",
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

export const preferences: Preferences = {
  fiatCurrency: "USD",
  fiatCurrencyIcon: "$",
  fiatCurrencyName: "United States Dollar",
}

export const account: Account = {
  name: "Account 1",
  icon: { uri: "obsidion-logo" },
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
    icon: { uri: "aztec" },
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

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
    address: "0x18239f7f28e6d03a59abf84e80e9fd63f09d4b1b07c5e2f07501eaa9189e2edc",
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
    address: "0x019a5d30902d543cae6f66f6ab0f1425c9a1fafac0fb9a789a9a0c05cf1bf343",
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
    address: "0x1d2d6f81c818f033ca8b57c83cf3a322293f0c8a7230caf48a8a89012fdb9283",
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
    address: "0x1d2d6f81c818f033ca8b57c83cf3a322293f0c8a7230caf48a8a89012fdb9283",
    favourite: true,
  },
  {
    name: "Porco",
    email: "porco@obsidion.io",
    phone: "+353 87 123 4567",
    address: "0x019a5d30902d543cae6f66f6ab0f1425c9a1fafac0fb9a789a9a0c05cf1bf343",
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

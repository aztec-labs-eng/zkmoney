import {
  type Chain,
  Client,
  createPublicClient,
  createWalletClient,
  http,
  PublicActions,
  WalletRpcSchema,
  WalletActions,
  publicActions,
  PublicRpcSchema,
  type PublicClient,
  type HttpTransport,
  fallback,
} from "viem"
import {
  type HDAccount,
  type PrivateKeyAccount,
  mnemonicToAccount,
  privateKeyToAccount,
} from "viem/accounts"
import { foundry } from "viem/chains"

// All the things in this file are copied from @aztec/ethereum
// We need this as @aztec/ethereum doesn't seem to work in the browser
// while we want this to be used in the wallet-web package

export const AZTEC_TEST_CHAIN_ID = 677692

export type L1Clients = {
  publicClient: PublicClient<HttpTransport, Chain>
  walletClient: Client<
    HttpTransport,
    Chain,
    PrivateKeyAccount,
    [...WalletRpcSchema, ...PublicRpcSchema],
    PublicActions<HttpTransport, Chain> & WalletActions<Chain, PrivateKeyAccount>
  >
}

/**
 * Creates a wallet and a public viem client for interacting with L1.
 * @param rpcUrls - List of RPC URLs to connect to L1.
 * @param mnemonicOrPrivateKeyOrHdAccount - Mnemonic or account for the wallet client.
 * @param chain - Optional chain spec (defaults to local foundry).
 * @param addressIndex - Optional index of the address to use from the mnemonic.
 * @returns - A wallet and a public client.
 */
export function createL1Clients(
  rpcUrls: string[],
  mnemonicOrPrivateKeyOrHdAccount: string | `0x${string}` | HDAccount | PrivateKeyAccount,
  chain: Chain = foundry,
  addressIndex?: number,
): L1Clients {
  if (!chain) {
    throw new Error("Chain is required")
  }
  const hdAccount =
    typeof mnemonicOrPrivateKeyOrHdAccount === "string"
      ? mnemonicOrPrivateKeyOrHdAccount.startsWith("0x")
        ? privateKeyToAccount(mnemonicOrPrivateKeyOrHdAccount as `0x${string}`)
        : mnemonicToAccount(mnemonicOrPrivateKeyOrHdAccount, { addressIndex })
      : mnemonicOrPrivateKeyOrHdAccount

  // From what I can see, this is the difference between the HDAccount and the PrivateKeyAccount
  // and we don't need it for anything. This lets us use the same type for both.
  // eslint-disable-next-line camelcase
  hdAccount.experimental_signAuthorization ??= () => {
    throw new Error("experimental_signAuthorization not implemented for HDAccount")
  }

  const walletClient = createWalletClient({
    account: hdAccount,
    chain,
    transport: fallback(rpcUrls.map((url) => http(url))),
  }).extend(publicActions)
  const publicClient = createPublicClient({
    chain,
    transport: fallback(rpcUrls.map((url) => http(url))),
    pollingInterval: 100,
  })

  return { walletClient, publicClient } as unknown as L1Clients
}

/**
 * Interface containing the connection and chain properties to interact with a blockchain.
 */
export interface EthereumChain {
  /**
   * An instance of the viem chain data.
   */
  chainInfo: Chain

  /**
   * The list of actual urls to be used.
   */
  rpcUrls: string[]
}

/**
 * Helper function to create an instance of Aztec Chain from an rpc url and api key.
 * @param rpcUrl - The rpc url of the chain or a chain identifier (e.g. 'testnet')
 * @param apiKey - An optional API key for the chain client.
 */
export function createEthereumChain(rpcUrls: string[], _chainId: number | string): EthereumChain {
  let chainId: number
  if (typeof _chainId === "string") {
    chainId = +_chainId
  } else {
    chainId = _chainId
  }
  if (chainId) {
    return {
      chainInfo: {
        id: chainId,
        name: "Ethereum",
        rpcUrls: {
          default: {
            http: rpcUrls,
          },
        },
        nativeCurrency: {
          decimals: 18,
          name: "Ether",
          symbol: "ETH",
        },
      },
      rpcUrls,
    }
  } else {
    return {
      chainInfo: foundry,
      rpcUrls,
    }
  }
}

/**
 * Helper function to determine if a chain id is an instance of Anvil
 */
export function isAnvilTestChain(_chainId: number | string): boolean {
  let chainId: number
  if (typeof _chainId === "string") {
    chainId = +_chainId
  } else {
    chainId = _chainId
  }
  const testChains = [foundry.id, AZTEC_TEST_CHAIN_ID]
  return testChains.includes(chainId)
}

/**
 * Which Aztec network a payment is made on, and where that network's node answers.
 *
 * This is not cosmetic. An invoice escrow's claim reads the chain id and the rollup version out of
 * its own context, and the terms an address commits to are minted against one network, so a link
 * made on the sandbox is not payable on mainnet and must not look as though it were. The choice
 * therefore travels with the link the wallet opens, and a page whose network differs from the
 * wallet's refuses to mint one.
 *
 * Stored beside the prover setting, in `chrome.storage.local`, so the popup and the pay page read
 * the same value and a reader sets it once.
 */

export const NETWORK_KEY = "network.config"

export type NetworkName = "sandbox" | "testnet" | "mainnet"

export const NETWORK_NAMES: readonly NetworkName[] = ["sandbox", "testnet", "mainnet"]

export interface NetworkChoice {
  name: NetworkName
  /** Where the node answers. Only the sandbox has an address worth defaulting. */
  nodeUrl: string
}

/**
 * The sandbox is the only network with a node address worth assuming: it is always the local one.
 * A reader choosing testnet or mainnet supplies the node, because guessing an endpoint here would
 * put payments on a chain nobody named.
 */
export const SANDBOX_NODE_URL = "http://localhost:8080"

export const DEFAULT_NETWORK: NetworkChoice = { name: "sandbox", nodeUrl: SANDBOX_NODE_URL }

function valid(value: unknown): value is NetworkChoice {
  const choice = value as NetworkChoice | undefined
  return (
    !!choice &&
    NETWORK_NAMES.includes(choice.name) &&
    typeof choice.nodeUrl === "string" &&
    choice.nodeUrl.length > 0
  )
}

/** The network this extension is set to. The sandbox until a reader says otherwise. */
export async function readNetwork(): Promise<NetworkChoice> {
  const stored = await chrome.storage.local.get(NETWORK_KEY)
  const choice = stored[NETWORK_KEY] as unknown
  return valid(choice) ? choice : DEFAULT_NETWORK
}

export async function writeNetwork(choice: NetworkChoice): Promise<void> {
  if (!valid(choice)) throw new Error(`not a network: ${JSON.stringify(choice)}`)
  try {
    new URL(choice.nodeUrl)
  } catch {
    throw new Error(`${choice.nodeUrl} is not a node URL`)
  }
  await chrome.storage.local.set({ [NETWORK_KEY]: choice })
}

/** What the reader is shown, and what rides the link. */
export const describeNetwork = (choice: NetworkChoice): string =>
  `${choice.name} (${new URL(choice.nodeUrl).host})`

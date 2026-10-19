import { type Address, type Hex, createPublicClient, erc20Abi, http, maxUint256 } from "viem"
import { switchChain, waitForTransactionReceipt, writeContract } from "wagmi/actions"
import { ETHEREUM_CHAIN_ID, chainById, type SourceChain } from "../config/chains"
import { tokenAddress, type TokenSymbol } from "../config/tokens"
import { TOKEN_MESSENGER_V2, burnArgs, computeMaxFee, fetchCctpFees, tokenMessengerV2Abi } from "./cctp"
import { loadDeployment } from "./deployment"
import { env } from "./env"
import { parseDestination, resolveDepositAddress, type Destination } from "./resolve"
import { railFor, type Rail } from "./route"
import { wagmiConfig } from "../wagmi"

/**
 * The whole send, as one async function the UI drives. Every phase is reported through
 * `onPhase` so the button and the status card can mirror it. The address is resolved inside the
 * flow, after the user pressed the button, so each deposit gets a fresh one.
 */

export type Phase =
  | { step: "resolving" }
  | { step: "quoting"; rail: Rail }
  | { step: "switching"; chainId: number }
  | { step: "approving" }
  | { step: "sending"; rail: Rail }
  | { step: "sent"; rail: Rail; txHash: Hex; recipient: Address; expectedOut: bigint }

export interface BridgeInput {
  chain: SourceChain
  token: TokenSymbol
  amount: bigint
  destination: string
  account: Address
  connectedChainId: number | undefined
}

export async function runBridge(input: BridgeInput, onPhase: (p: Phase) => void): Promise<void> {
  const { chain, token, amount, account } = input
  const rail = railFor(chain, token)
  if (!rail) throw new Error(`${token} is not available on ${chain.name}.`)

  // 1. Destination: a pasted address as is, a tag through the Resolver, fresh for this deposit.
  onPhase({ step: "resolving" })
  const recipient = await resolveRecipient(parseDestination(input.destination, env.ensDomain))

  // 2. Quote while still off the wallet, so a failed quote costs nothing.
  onPhase({ step: "quoting", rail })
  const srcToken = tokenAddress(chain, token)!
  const cctpMaxFee = rail === "cctp" ? computeMaxFee(amount, await fetchCctpFees(chain.cctpDomain!)) : 0n

  // 3. Right chain.
  if (input.connectedChainId !== chain.id) {
    onPhase({ step: "switching", chainId: chain.id })
    await switchChain(wagmiConfig, { chainId: chain.id })
  }

  // 4. Send per rail.
  if (rail === "direct") {
    onPhase({ step: "sending", rail })
    const txHash = await writeContract(wagmiConfig, {
      chainId: chain.id,
      address: srcToken,
      abi: erc20Abi,
      functionName: "transfer",
      args: [recipient, amount],
    })
    onPhase({ step: "sent", rail, txHash, recipient, expectedOut: amount })
    return
  }

  await ensureAllowance(chain.id, srcToken, account, TOKEN_MESSENGER_V2, amount, onPhase)
  onPhase({ step: "sending", rail })
  const txHash = await writeContract(wagmiConfig, {
    chainId: chain.id,
    address: TOKEN_MESSENGER_V2,
    abi: tokenMessengerV2Abi,
    functionName: "depositForBurnWithHook",
    args: burnArgs({ amount, mintRecipient: recipient, burnToken: srcToken, maxFee: cctpMaxFee }),
  })
  onPhase({ step: "sent", rail, txHash, recipient, expectedOut: amount - cctpMaxFee })
}

async function resolveRecipient(dest: Destination | null): Promise<Address> {
  if (!dest) throw new Error("Enter your zk.money tag, or paste a deposit address from the app.")
  if (dest.kind === "address") return dest.address
  const deployment = await loadDeployment()
  return resolveDepositAddress(publicClientFor(ETHEREUM_CHAIN_ID), deployment.sipaResolver, dest.name)
}

async function ensureAllowance(
  chainId: number,
  token: Address,
  owner: Address,
  spender: Address,
  amount: bigint,
  onPhase: (p: Phase) => void,
) {
  const allowance = await publicClientFor(chainId).readContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [owner, spender],
  })
  if (allowance >= amount) return
  onPhase({ step: "approving" })
  // Exact approval: the spender is a protocol contract, but the user is bridging once.
  const hash = await writeContract(wagmiConfig, {
    chainId,
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, amount === 0n ? maxUint256 : amount],
  })
  await waitForTransactionReceipt(wagmiConfig, { chainId, hash })
}

/** A read-only client over the chain table's RPC, independent of the connected wallet. */
function publicClientFor(chainId: number) {
  const chain = chainById(chainId)
  if (!chain) throw new Error(`Unknown chain ${chainId}`)
  return createPublicClient({ transport: http(chain.rpc) })
}

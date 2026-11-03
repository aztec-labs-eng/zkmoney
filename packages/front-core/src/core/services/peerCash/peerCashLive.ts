import { createCashClient, type CashReceiveLeg } from "@zkp2p/cash"
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  parseAbi,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem"
import { base } from "viem/chains"
import { AcrossBridgeIn } from "../crossChain/acrossBridgeIn"
import { attestedCctpMessage } from "./circleIris"
import type { CashOutOrder, CashOutPorts } from "./cashOutTask"
import { BASE_CHAIN_ID } from "./cashOutRoute"
import { WalletError } from "../../../engine/errors"

export const BASE_USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
/** CCTP V2's MessageTransmitter, at one address on every chain it serves. */
export const CCTP_MESSAGE_TRANSMITTER: Address = "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64"
export const ACROSS_API_URL = "https://app.across.to/api"
/** Base mainnet's public RPC. */
export const BASE_RPC_URL = "https://mainnet.base.org"

const RECEIVE_MESSAGE = parseAbi([
  "function receiveMessage(bytes message, bytes attestation) returns (bool)",
])

type CashOrderView = Awaited<ReturnType<ReturnType<typeof createCashClient>["order"]>>

const orderOf = (order: CashOrderView): CashOutOrder => ({
  sold: order.filledAmount,
  closed: !order.isInFlight && (order.state === "delivered" || order.state === "returned"),
  canClose: order.nextActions.includes("withdraw"),
})

export interface PeerCashLiveDeps {
  baseRpcUrl: string
  account(index: number): PrivateKeyAccount
  releaseTx: CashOutPorts["releaseTx"]
  depositAddress(): Promise<Address>
  /** DAI on L1: what the bridge back delivers, so the deposit sweeps like any other. */
  l1Dai: Address
}

/** The cash-out ports on Base mainnet, Circle, Peer and Across. */
export function peerCashLive(deps: PeerCashLiveDeps): CashOutPorts {
  const transport = http(deps.baseRpcUrl)
  const client = createPublicClient({ chain: base, transport })
  const cash = createCashClient({ environment: "production", transport, referrer: "zk.money" })
  const across = new AcrossBridgeIn(ACROSS_API_URL)
  const signer = (account: PrivateKeyAccount) =>
    createWalletClient({ account, chain: base, transport })
  const confirmed = async (hash: Hex) => {
    const receipt = await client.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new WalletError("unknown", `Base tx ${hash} reverted`)
    return hash
  }
  return {
    account: deps.account,
    releaseTx: deps.releaseTx,
    attestation: (tx) => attestedCctpMessage(tx),
    base: {
      ethBalance: (address) => client.getBalance({ address }),
      usdcBalance: (address) =>
        client.readContract({
          address: BASE_USDC,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [address],
        }),
      nonce: (address) => client.getTransactionCount({ address }),
      mint: async (account, { message, attestation }) =>
        confirmed(
          await signer(account).writeContract({
            address: CCTP_MESSAGE_TRANSMITTER,
            abi: RECEIVE_MESSAGE,
            functionName: "receiveMessage",
            args: [message, attestation],
          }),
        ),
      send: async (account, tx) =>
        confirmed(
          await signer(account).sendTransaction({ to: tx.to, data: tx.data, value: tx.value }),
        ),
    },
    peer: {
      async open(account, amount, payouts) {
        // The currencies come from Peer's own capability list, which types them as its currency union.
        const receive = payouts.map(({ platform, currencies, payee }) => ({
          platform,
          currencies,
          payee,
        })) as unknown as [CashReceiveLeg, ...CashReceiveLeg[]]
        const result = await cash.cashout({ amount, receive }, { signer: signer(account) })
        return { depositId: result.depositId }
      },
      order: async (depositId) => orderOf(await cash.order(depositId)),
      async orders(owner) {
        return (await cash.orders(owner)).map((order) => ({
          ...orderOf(order),
          depositId: order.depositId,
          listed: order.totalAmount,
        }))
      },
      async close(account, depositId) {
        await cash.withdraw(depositId, { signer: signer(account) })
      },
    },
    bridgeBack: {
      depositAddress: deps.depositAddress,
      quote: (depositor, amount, recipient) =>
        across.quote({
          originChainId: BASE_CHAIN_ID,
          inputToken: BASE_USDC,
          destinationChainId: 1,
          outputToken: deps.l1Dai,
          depositor,
          recipient,
          inputAmount: amount,
        }),
      status: (originTxHash) => across.status(BASE_CHAIN_ID, originTxHash),
    },
  }
}

/** What buyers would pay for `amount` USDC on `platform` in `currency`, at the oracle rate a fill binds. */
export interface CashOutEstimate {
  receive: number
  /** The oracle reading is old: the figure may be off. */
  stale: boolean
  /** Peer's recent first-fill time for the pair, as its own label. */
  eta?: string
}

/** Peer Cash's read-only estimates on Base mainnet. */
export function peerCashEstimates(baseRpcUrl: string) {
  const cash = createCashClient({
    environment: "production",
    transport: http(baseRpcUrl),
    referrer: "zk.money",
  })
  return {
    async estimate(amount: bigint, platform: string, currency: string): Promise<CashOutEstimate> {
      const quote = await cash.estimate(
        { amount, platform, currency: currency as Parameters<typeof cash.estimate>[0]["currency"] },
        { includeEta: true },
      )
      return {
        receive: quote.receiveAmount,
        stale: !!quote.stale,
        ...(quote.eta ? { eta: quote.eta.label } : {}),
      }
    },
  }
}

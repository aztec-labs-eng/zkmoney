/** The page's connected L1 wallet: what it shows and the commands that change it. */
import {
  BaseError,
  ChainMismatchError,
  ProviderDisconnectedError,
  UserRejectedRequestError,
  type Hex,
  type PublicClient,
} from "viem"
import type { Pace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import type { ReadonlyStore } from "../store/store"
import type { L1Clients, L1ExitChannel, L1ExitStage, PlatformL1Wallet } from "./page"

/** A live L1 receipt wait's interval. viem keeps its own timer, which no pace wake reaches. */
export const L1_RECEIPT_POLL_MS = 4_000

/** What the page knows of the connected L1 wallet. */
export interface L1WalletView {
  /** The account deposits send from: the app's pick, not the wallet's. */
  account: Hex | null
  /** Every account the wallet has permitted for this origin. */
  accounts: Hex[]
  chainId: number | null
  /** Connector name for display ("Deposit from Rainbow"). */
  walletName: string | null
  connecting: boolean
  /** The connect picker shows, or a `connectAnother` asked for it and it has not shown yet. */
  pickerOpen: boolean
  /** The ask the page opens the connect picker for: set until the picker shows for it. */
  reopen?: number
}

/** The wallet a `connectAnother` connected. */
export interface ConnectedWallet {
  account: Hex
  chainId: number | null
  walletName: string | null
}

/** The page's connected L1 wallet: a live Store and the commands that change it. */
export interface L1Wallet {
  view: ReadonlyStore<L1WalletView>
  /**
   * Drops the connected wallet and asks the page for the connect picker. Resolves with the next
   * wallet that connects while the picker is asked for, shows, or has a connect out; undefined
   * when the picker closes with no wallet and no connect out, a later `connectAnother` replaced
   * this one, or `signal` aborted.
   */
  connectAnother(signal?: AbortSignal): Promise<ConnectedWallet | undefined>
  /** The page's connect picker opened or closed. */
  pickerSeen(open: boolean): void
  /** Drops the wagmi session. The wallet itself stays permitted until the user revokes it. */
  disconnect(): void
  /** Switches the wallet to `chainId` (the connector adds it when missing); true once switched. */
  switchNetwork(chainId: number): Promise<boolean>
  /** Sends from `account`, held until the wallet switches its active account. */
  selectAccount(account: Hex): void
  /**
   * Re-opens the wallet's permission picker to grant more accounts, then sends from `prefer` when
   * granted, else from the first permitted account. False when the wallet refused.
   */
  switchAccount(prefer?: Hex): Promise<boolean>
  /** A signing client over the connected wallet, sending from `from` when it is still permitted. */
  clients(chainId: number, from?: Hex): Promise<L1Clients>
}

/** An EIP-1193 provider: the connected wallet as viem's `custom` transport takes it. */
export type Eip1193 = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
}

// Some wallets behind WalletConnect reject with a generic code and only say so in the message.
const REJECTION_MESSAGE =
  /^(the )?user (has )?(rejected|denied|cancell?ed)\b|\b(rejected|denied|cancell?ed) by (the )?user\b/i

/** True when the user dismissed the wallet's prompt, however deeply viem wrapped it. */
export function isWalletRejection(err: unknown): boolean {
  if (err instanceof BaseError) {
    return (
      err.walk(
        (e) =>
          e instanceof UserRejectedRequestError ||
          (e instanceof BaseError && REJECTION_MESSAGE.test(e.details)),
      ) !== null
    )
  }
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown }
  return (
    code === UserRejectedRequestError.code ||
    (typeof message === "string" && REJECTION_MESSAGE.test(message))
  )
}

const WALLETCONNECT_USER_DISCONNECTED = 6000
const DISCONNECT_MESSAGE = /^user disconnected\.?$/i

export function isWalletDisconnect(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const { code, details, message, cause } = err as Record<string, unknown>
  const text = details ?? message
  return (
    code === ProviderDisconnectedError.code ||
    code === WALLETCONNECT_USER_DISCONNECTED ||
    (typeof text === "string" && DISCONNECT_MESSAGE.test(text)) ||
    isWalletDisconnect(cause)
  )
}

export function isWrongNetwork(err: unknown): boolean {
  return err instanceof BaseError && err.walk((e) => e instanceof ChainMismatchError) !== null
}

/**
 * viem retries a failed eth_sendTransaction as wallet_sendTransaction. WalletConnect forwards that to
 * its public RPC, whose error then replaces the wallet's own, a rejection included. Refusing it here
 * makes viem rethrow the original.
 */
export function withoutWalletNamespace(provider: Eip1193): Eip1193 {
  return {
    request: (args) =>
      args.method === "wallet_sendTransaction"
        ? Promise.reject({ code: -32601, message: "Method not found" })
        : provider.request(args),
  }
}

/**
 * The connected wallet pays the gas and is itself the destination. Receipts are polled over the
 * front's own RPC, not the wallet's: a wallet behind a WalletConnect relay may answer no reads.
 */
export async function walletExitChannel(
  wallet: Pick<PlatformL1Wallet, "clients">,
  opts: {
    chainId: number
    publicClient: PublicClient
    /** The page's: the receipt wait polls at its interval. */
    pace: Pick<Pace, "foreignMs">
    from?: Hex
    onStage?: (stage: L1ExitStage) => void
  },
): Promise<L1ExitChannel> {
  const { walletClient, account, chain } = await wallet.clients(opts.chainId, opts.from)
  const { publicClient } = opts
  return {
    target: account,
    sendTransaction: async (to, data) => {
      const block = await publicClient.getBlock({ blockTag: "latest" })
      // EIP-7825 caps individual transactions on Ethereum and Sepolia independently of the
      // block limit. Local/other chains retain their own block limit.
      const transactionCap = chain.id === 1 || chain.id === 11155111 ? 16_777_216n : block.gasLimit
      const limit = block.gasLimit < transactionCap ? block.gasLimit : transactionCap
      // Bound the estimate too: some RPCs otherwise simulate against the larger block limit.
      // Propagate estimation errors before signing; never let a wallet substitute a fallback.
      const estimate = await publicClient.estimateGas({ to, data, account, gas: limit })
      if (estimate > limit) {
        throw new WalletError(
          "tx.overGasLimit",
          `gas estimate ${estimate} exceeds the limit ${limit}`,
        )
      }
      const buffered = (estimate * 120n + 99n) / 100n
      const gas = buffered < limit ? buffered : limit
      opts.onStage?.("signing")
      return walletClient.sendTransaction({ to, data, account, chain, gas })
    },
    waitForReceipt: async (hash) => {
      opts.onStage?.("confirming")
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: opts.pace.foreignMs(L1_RECEIPT_POLL_MS),
      })
      return receipt.status === "success"
    },
  }
}

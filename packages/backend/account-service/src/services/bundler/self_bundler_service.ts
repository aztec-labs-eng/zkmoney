import {
  type Hex,
  type PublicClient,
  type WalletClient,
  TransactionReceiptNotFoundError,
  nonceManager,
  parseEventLogs,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  EntryPointAbi,
  type PackedUserOperation,
  getUserOpHash,
  handleOps,
} from "@oxide/l1-contracts"

import { ENTRYPOINT, createBundlerWalletClient } from "../../clients.js"
import { HttpError } from "../../httpError.js"
import type { BundlerService, UserOpReceipt } from "./bundler_service.js"

export interface SelfBundlerConfig {
  l1RpcUrl: string
  chainId: bigint
  /** Raw dev key for the EOA that submits `handleOps` and receives the gas refund. */
  privateKey: Hex
}

/** Self-bundles UserOps through the EntryPoint from a funded dev EOA. */
export class SelfBundlerService implements BundlerService {
  /** userOpHash → the handleOps tx that carried it. In-memory: receipts of ops bundled by this instance. */
  private readonly submitted = new Map<Hex, Hex>()
  private readonly walletClient: WalletClient
  private readonly bundlerEOA: Hex

  constructor(config: SelfBundlerConfig, private readonly publicClient: PublicClient) {
    const account = privateKeyToAccount(config.privateKey, { nonceManager })
    this.bundlerEOA = account.address
    this.walletClient = createBundlerWalletClient(account, config.l1RpcUrl, config.chainId)
  }

  getInfo(): Record<string, unknown> {
    return { service: "bundler", entryPoint: ENTRYPOINT, mode: "self", account: this.bundlerEOA }
  }

  userOpHash(op: PackedUserOperation): Promise<Hex> {
    return getUserOpHash(this.publicClient, ENTRYPOINT, op)
  }

  async bundle(op: PackedUserOperation): Promise<{ userOpHash: Hex }> {
    const userOpHash = await this.userOpHash(op)
    // Deterministic duplicate oracle: a re-POST of an op this instance already carried is a
    // typed duplicate — custody exists, and resubmitting would only AA25-revert a fresh tx.
    if (this.submitted.has(userOpHash)) {
      console.log(`[bundler/bundle] duplicate: ${userOpHash} already carried by this instance`)
      throw new HttpError(409, "op already submitted", { details: { reason: "duplicate" } })
    }
    const { txHash } = await handleOps(
      this.walletClient,
      this.publicClient,
      ENTRYPOINT,
      [op],
      this.bundlerEOA,
    )
    this.submitted.set(userOpHash, txHash)
    console.log(`[bundler/self] bundled UserOp ${userOpHash} for ${op.sender} (${txHash})`)
    return { userOpHash }
  }

  async getReceipt(userOpHash: Hex): Promise<UserOpReceipt | null> {
    const txHash = this.submitted.get(userOpHash)
    if (!txHash) return null
    let receipt
    try {
      receipt = await this.publicClient.getTransactionReceipt({ hash: txHash })
    } catch (err) {
      if (err instanceof TransactionReceiptNotFoundError) return null
      throw err
    }
    // A reverted handleOps tx means the op never validated; otherwise the op's outcome is in
    // its UserOperationEvent (the EntryPoint swallows execution reverts, so the tx alone
    // can't tell).
    if (receipt.status !== "success") return { txHash, success: false }
    const events = parseEventLogs({
      abi: EntryPointAbi,
      eventName: "UserOperationEvent",
      logs: receipt.logs,
    })
    const event = events.find((e) => e.args.userOpHash.toLowerCase() === userOpHash.toLowerCase())
    return { txHash, success: event?.args.success ?? false }
  }
}

import type { Account } from "@aztec-labs/aztec.js/account"
import type { TxReceipt } from "@aztec-labs/stdlib/tx"
import { getSponsoredFeePaymentMethod } from "../feePaymentMethod/index.js"
import type { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import type { SendInteractionOptions, TxSendResultMined } from "@aztec-labs/aztec.js/contracts"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Gas, GasFees, GasSettings } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { retryUntil } from "@aztec-labs/foundation/retry"
import { createAztecNodeDebugClient } from "@aztec-labs/stdlib/interfaces/client"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"

export async function getBlockBaseMaxFees(
  node: Pick<AztecNode, "getCurrentMinFees" | "getBlockData">,
): Promise<GasFees> {
  const minFees = await node.getCurrentMinFees()
  const blockFees = (await node.getBlockData("latest"))?.header.globalVariables.gasFees
  if (!blockFees) return minFees
  return new GasFees(
    minFees.feePerDaGas > blockFees.feePerDaGas ? minFees.feePerDaGas : blockFees.feePerDaGas,
    minFees.feePerL2Gas > blockFees.feePerL2Gas ? minFees.feePerL2Gas : blockFees.feePerL2Gas,
  )
}

export const createAsyncTransaction = <T, R>(
  initFn: () => Promise<T & { txHash: string }>,
  waitFn: (result: T & { txHash: string }) => Promise<R>,
): {
  txPromise: Promise<R>
  txHash: Promise<string>
  sentTx: Promise<T & { txHash: string }>
} => {
  const initPromise = initFn()

  const promiseChain = initPromise.then(waitFn)

  const txHashPromise = initPromise.then((result) => result.txHash)

  txHashPromise.catch(() => {})

  const sentTxPromise = initPromise.then((result) => result)
  sentTxPromise.catch(() => {})

  return {
    txPromise: promiseChain,
    txHash: txHashPromise,
    sentTx: sentTxPromise,
  }
}

export const processBatch = async <T, R>(
  batch: T[],
  processor: (item: T) => Promise<R>,
  batchNumber?: number,
): Promise<R[]> => {
  const results = await Promise.all(batch.map(processor))
  if (batchNumber !== undefined) {
    console.log(`Batch ${batchNumber} processing completed`)
  }
  return results
}

const feeJuiceContracts = new WeakMap<ObsidionWallet, FeeJuiceContract>()

export type EmptyTxFeePaymentMethod = FeePaymentMethod | null

export const sendEmptyTx = async (
  wallet: ObsidionWallet,
  account: Account,
  feePaymentMethod?: EmptyTxFeePaymentMethod,
): Promise<TxSendResultMined<TxReceipt>> => {
  console.log("sendEmptyTx...")

  let feeJuiceContract = feeJuiceContracts.get(wallet)
  if (!feeJuiceContract) {
    const { FeeJuiceContract } = await import("@aztec-labs/aztec.js/protocol")
    feeJuiceContract = FeeJuiceContract.withWallet(wallet)
    feeJuiceContracts.set(wallet, feeJuiceContract)
  }

  const sendOptions: SendInteractionOptions = {
    from: account.getAddress(),
  }

  const { txsLimits } = await wallet.node.getNodeInfo()
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: await getBlockBaseMaxFees(wallet.node),
    gasLimits: Gas.from(txsLimits.gas),
  })

  if (feePaymentMethod === null) {
    sendOptions.fee = { gasSettings }
  } else {
    const paymentMethod = feePaymentMethod ?? (await getSponsoredFeePaymentMethod(wallet.pxe))
    sendOptions.fee = {
      paymentMethod,
      gasSettings: paymentMethod.getGasSettings() ?? gasSettings,
    }
  }

  return await feeJuiceContract.methods.check_balance(0n).send(sendOptions)
}

export const sendEmptyTxs = async (
  wallet: ObsidionWallet,
  account: Account,
  count: number,
  feePaymentMethod?: EmptyTxFeePaymentMethod,
) => {
  for (let i = 0; i < count; i++) {
    const currentBlock = await wallet.node.getBlockNumber()
    await sendEmptyTx(wallet, account, feePaymentMethod)

    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      const newBlock = await wallet.node.getBlockNumber()
      if (newBlock > currentBlock) {
        break
      }
    }
  }
}

const WARP_SLOT_TAKEN = /is expired: L1 synced to/

type SandboxWarpOptions = { timeoutSeconds?: number; nodeUrl?: string }

const ignoreLostSlot = (error: Error) => {
  if (!WARP_SLOT_TAKEN.test(error.message)) throw error
}

async function warpSandboxUntil(
  ready: () => Promise<boolean>,
  description: string,
  options?: SandboxWarpOptions,
): Promise<void> {
  const debug = createAztecNodeDebugClient(options?.nodeUrl ?? AZTEC_NODE_URL)
  await retryUntil(
    async () => {
      if (await ready()) return true
      await debug.warpL2TimeAtLeastBy(1).catch(ignoreLostSlot)
      return undefined
    },
    description,
    options?.timeoutSeconds ?? 300,
    1,
  )
}

export async function waitForSandboxL1ToL2Message(
  node: AztecNode,
  messageHash: Fr,
  options?: SandboxWarpOptions,
): Promise<void> {
  await warpSandboxUntil(
    () => isL1ToL2MessageReady(node, messageHash),
    `L1→L2 message ${messageHash}`,
    options,
  )
}

export async function warpSandboxTimeTo(
  node: AztecNode,
  timestamp: number,
  options?: SandboxWarpOptions,
): Promise<void> {
  await createAztecNodeDebugClient(options?.nodeUrl ?? AZTEC_NODE_URL)
    .warpL2TimeAtLeastTo(timestamp)
    .catch(ignoreLostSlot)
  await warpSandboxUntil(
    async () => {
      const latest = (await node.getBlockData("latest"))?.header.globalVariables.timestamp
      return latest !== undefined && latest >= BigInt(timestamp)
    },
    `L2 time ${timestamp}`,
    options,
  )
}

export async function chainEpochDay(wallet: ObsidionWallet): Promise<number> {
  const block = await wallet.node.getBlock("latest" as never)
  if (!block) throw new Error("no L2 block — is the node running?")
  return epochDay(block.header.globalVariables.timestamp)
}

export function epochDay(timestampSeconds: number | bigint): number {
  return Number(BigInt(timestampSeconds) / 86400n)
}

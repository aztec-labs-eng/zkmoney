/**
 * Publish L1 operations on the canonical v5 rollup for a relayer to execute.
 *
 * The tier→method mapping comes from the encoder, the same way the app does it; this helper
 * exists because the app's own broadcast module is React Native code Node cannot import.
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { EthAddress } from "@aztec/foundation/eth-address"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { encodeL1OperationCalldata } from "@oxide/oxide-lib/l1_operation_calldata.js"

import { setupHarnessWallet } from "./oxideStackHarness"

export interface EmittedL1Operation {
  target: EthAddress
  payoutToken: EthAddress
  calldata: Buffer
}

/**
 * Broadcast each operation from the harness wallet, one transaction apiece — the app publishes
 * one per step invocation, and batching here would test a shape nothing ships.
 */
export async function broadcastOperations(operations: EmittedL1Operation[]): Promise<string[]> {
  const broadcasterAddress = process.env.MIGRATION_SIPA_BROADCASTER
  if (!broadcasterAddress) {
    throw new Error(
      "MIGRATION_SIPA_BROADCASTER is unset — the broadcast phase needs the canonical " +
        "SIPABroadcaster address from the harness deployment",
    )
  }

  const { wallet } = await setupHarnessWallet({ proverEnabled: true })
  const node = createAztecNodeClient(process.env.AZTEC_NODE_URL ?? "http://localhost:8081")

  const { SIPABroadcasterContract } = await import("@obsidion/contracts")
  const address = AztecAddress.fromString(broadcasterAddress)
  const instance = await node.getContract(address)
  if (!instance) {
    throw new Error(`SIPABroadcaster not deployed at ${broadcasterAddress} on the canonical node`)
  }
  await wallet.pxe.registerContract({
    instance,
    artifact: (SIPABroadcasterContract as { artifact: unknown }).artifact,
  })
  const broadcaster = await (
    SIPABroadcasterContract as unknown as {
      at(a: AztecAddress, w: unknown): Promise<Record<string, never>>
    }
  ).at(address, wallet)

  const txHashes: string[] = []
  for (const op of operations) {
    const { tier, bytesLen, fields } = encodeL1OperationCalldata(op.calldata)
    const methods = (broadcaster as unknown as { methods: Record<string, Function> }).methods
    // NO_WAIT so `send` resolves to the tx handle rather than waiting for checkpointing — the
    // relayer poll downstream is what establishes execution. Same shape the app uses.
    const sendOptions = await wallet.getDefaultSendOptions(wallet.getAddress())
    const { txHash } = await methods[tier.method](op.target, op.payoutToken, bytesLen, fields).send({
      ...sendOptions,
      wait: NO_WAIT,
    })
    txHashes.push(String(txHash))
  }
  return txHashes
}

/**
 * Publish L1 operations on the canonical v5 rollup for a relayer to execute.
 *
 * The tier→method mapping comes from the encoder, the same way the app does it; this helper
 * exists because the app's own broadcast module is React Native code Node cannot import. The
 * broadcaster is loaded from the FRESH artifact (the vendored one lacks broadcast_l1_operation_*).
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { EthAddress } from "@aztec/foundation/eth-address"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { BatchCall, Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import {
  encodeL1OperationCalldata,
  L1OperationCondition,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import { MAX_EXIT_CALLS_PER_TX } from "@obsidion/core/constants"

import freshSipaJson from "../../../contracts/src/artifacts/target/sipa_broadcaster_contract/sipa_broadcaster_contract-SIPABroadcaster.json"
import { setupHarnessWallet } from "./oxideStackHarness"
import { getSponsoredFeePaymentMethod } from "../../src/index.js"

export interface EmittedL1Operation {
  target: EthAddress
  payoutToken: EthAddress
  calldata: Buffer
}

/**
 * Broadcast the operations from the harness wallet in `MAX_EXIT_CALLS_PER_TX`-sized batches —
 * the same shape the app ships. Returns one tx hash per batch.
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
  // The harness wallet has no accounts; add the `--test-accounts` genesis accounts and pay via
  // the sponsored FPC (same setup the deploy uses).
  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (a) => {
      const m = await wallet.createSchnorrAccount(a.secret, a.salt, a.signingKey, a.type)
      return m.getAccountContract().getAccount(await m.getCompleteAddress())
    }),
  )
  await wallet.setAccounts(accounts)
  const from = accounts[0]
  const paymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  const node = createAztecNodeClient(process.env.AZTEC_NODE_URL ?? "http://localhost:8081")
  const artifact: ContractArtifact = loadContractArtifact(
    freshSipaJson as unknown as NoirCompiledContract,
  )
  const address = AztecAddress.fromStringUnsafe(broadcasterAddress)
  const instance = await node.getContract(address)
  if (!instance) {
    throw new Error(`SIPABroadcaster not deployed at ${broadcasterAddress} on the canonical node`)
  }
  await wallet.registerContract(instance, artifact)
  const broadcaster = await Contract.at(address, artifact, wallet)

  const txHashes: string[] = []
  for (let i = 0; i < operations.length; i += MAX_EXIT_CALLS_PER_TX) {
    const chunk = operations.slice(i, i + MAX_EXIT_CALLS_PER_TX)
    const calls = chunk.map((op) => {
      const { tier, bytesLen, fields } = encodeL1OperationCalldata(op.calldata)
      return broadcaster.methods[tier.method](
        op.target,
        op.payoutToken,
        bytesLen,
        fields,
        L1OperationCondition.broadcastBlockProven(),
      )
    })
    // Wait for the broadcast to mine — the relayer scans the v5 rollup's logs for it.
    const receipt = await new BatchCall(wallet, calls).send({
      from: from.getAddress(),
      fee: { paymentMethod },
    })
    txHashes.push(String(receipt.txHash))
  }
  return txHashes
}

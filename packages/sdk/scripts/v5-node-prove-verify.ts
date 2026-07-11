/**
 * v5 proving smoke (throwaway): CONTROL for the on-device cross-verify.
 *
 * Proves a private transfer IN NODE (bb.js), then runs its chonk proof through the EXACT harness
 * v5-wasm-verify.ts uses on the device proof — chonkVerifyFromFields + ProtocolCircuitVks
 * ['HidingKernelToRollup'].keyAsBytes (identical to bb-prover's BBCircuitVerifier.verifyProof).
 *
 *   valid=true here  ⇒ harness is correct; a device proof that verifies false is genuinely invalid.
 *   valid=false here ⇒ harness/vk is wrong, so the device false is not conclusive.
 *
 * Run with the sandbox up:
 *   pnpm -C packages/sdk exec tsx scripts/v5-node-prove-verify.ts
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Barretenberg, BackendType } from "@aztec/bb.js"
import { ProtocolCircuitVks } from "@aztec/noir-protocol-circuits-types/server/vks"

import { ObsidionWalletTest } from "../src/obsidion/ObsidionWalletTest.js"
import {
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
} from "../src/feePaymentMethod/sponsored_fpc.js"
import { ContractService, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION, Network } from "@obsidion/contracts"

const NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const MINT = 1000n
const SEND = 100n

async function main() {
  const node = createAztecNodeClient(NODE_URL)
  const wallet = await ObsidionWalletTest.create(node, { proverEnabled: true })

  const accountsData = await getInitialTestAccountsData()
  const managers = await Promise.all(
    accountsData.map((a) => wallet.createSchnorrAccount(a.secret, a.salt, a.signingKey, a.type)),
  )
  const accounts = await Promise.all(
    managers.map(async (m) => m.getAccountContract().getAccount(await m.getCompleteAddress())),
  )
  await wallet.setAccounts(accounts as any)
  const alice = accounts[0]!.getAddress()
  const bob = accounts[1]!.getAddress()

  ContractService.resetInstance()
  ContractService.getInstance(
    new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX),
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    { useHardcodedArtifact: true, useLocalArtifactForToken: true },
    "",
  )

  const fpcInstance = await getSponsoredFPCInstance()
  await wallet.pxe.registerContract({ instance: fpcInstance, artifact: SponsoredFPCContractArtifact })
  const fee = { paymentMethod: await getSponsoredFeePaymentMethod(wallet.pxe) }

  const artifactJson = await import(
    "../../contracts/src/artifacts/target/wonderland_token/token_contract-Token.json"
  )
  const artifact = loadContractArtifact((artifactJson as any).default ?? (artifactJson as any))

  console.log(`[control] deploying token + minting ${MINT} to alice...`)
  const deployment = Contract.deploy(wallet as any, artifact, ["SmokeToken", "SMK", 18, alice, alice], "constructor_with_minter")
  const deployed = await deployment.send({ from: alice, fee } as any)
  const token = (deployed as any).contract ?? (await (deployed as any).deployed())
  await token.methods.mint_to_private(alice, MINT).send({ from: alice, fee } as any)

  console.log(`[control] PROVING (not sending) transfer alice -> bob (${SEND})...`)
  const exec = await token.methods.transfer_private_to_private(alice, bob, SEND, 0).request({ from: alice })
  const provenTx = await wallet.proveTx(exec, { from: alice, fee } as any)

  // Reconstruct fields-with-public-inputs exactly like bb-prover's BBCircuitVerifier.verifyProof.
  const proofWithPubInputs = provenTx.chonkProof.attachPublicInputs(provenTx.data.publicInputs().toFields())
  const fields = proofWithPubInputs.fieldsWithPublicInputs.map((f: any) => new Uint8Array(f.toBuffer()))
  console.log(`[control] node proof has ${fields.length} fields-with-public-inputs`)

  const api = await Barretenberg.new({ backend: BackendType.Wasm })
  const vk = new Uint8Array((ProtocolCircuitVks as Record<string, { keyAsBytes: Uint8Array }>)["HidingKernelToRollup"].keyAsBytes)
  const t0 = Date.now()
  const { valid } = await api.chonkVerifyFromFields({ proof: fields, vk })
  console.log(`[control] HidingKernelToRollup (vk ${vk.byteLength}B) -> valid=${valid} (${Date.now() - t0}ms)`)
  await api.destroy()

  console.log(
    valid
      ? "[control] ✅ node proof verifies TRUE via the same harness — harness is correct"
      : "[control] ❌ node proof verifies FALSE — harness/vk is wrong, device result is inconclusive",
  )
  process.exit(valid ? 0 : 3)
}

main().catch((e) => {
  console.error("[control] failed:", e)
  process.exit(1)
})

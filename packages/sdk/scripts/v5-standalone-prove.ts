/**
 * v5 proving smoke (throwaway, standalone): validate that Aztec v5 CLIENT proving
 * works in Node against the local sandbox, with NO @obsidion/l1-bridge / vendor-oxide.
 *
 * Reuses the proven ObsidionWalletTest (imported directly from source, bypassing the
 * @obsidion/sdk package index whose xmtp re-exports pull the unbuilt l1-bridge). Deploys
 * the upstream vanilla Token, mints a private balance, and does a REAL proven private
 * transfer (PXE proverEnabled=true → bb.js generates an actual client proof). A
 * multi-second transfer that lands with correct balances ⇒ v5 client proving works.
 * This is the Node analogue of the on-device chonk proof.
 *
 * Run with the sandbox up (AZTEC_SLOT_DURATION=24 aztec start --local-network):
 *   pnpm -C packages/sdk exec tsx scripts/v5-standalone-prove.ts
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

// Direct-source SDK imports — the package index (src/index.ts) pulls xmtp → @obsidion/l1-bridge.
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
  console.log(`[smoke] connecting to node ${NODE_URL}`)
  const node = createAztecNodeClient(NODE_URL)

  console.log(`[smoke] creating client PXE with proverEnabled=true`)
  const wallet = await ObsidionWalletTest.create(node, { proverEnabled: true })

  // Register the genesis funded Schnorr accounts on this PXE.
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
  console.log(`[smoke] alice ${alice.toString()}`)
  console.log(`[smoke] bob   ${bob.toString()}`)

  // ContractService singleton (local artifacts, no address-registry backend).
  ContractService.resetInstance()
  ContractService.getInstance(
    new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX),
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    { useHardcodedArtifact: true, useLocalArtifactForToken: true },
    "",
  )

  // Canonical auto-deployed SponsoredFPC (salt 0) for fees.
  const fpcInstance = await getSponsoredFPCInstance()
  await wallet.pxe.registerContract({ instance: fpcInstance, artifact: SponsoredFPCContractArtifact })
  const fee = { paymentMethod: await getSponsoredFeePaymentMethod(wallet.pxe) }
  console.log(`[smoke] SponsoredFPC ${fpcInstance.address.toString()}`)

  console.log(`[smoke] loading wonderland Token artifact (v5-compiled in-repo)...`)
  const artifactJson = await import(
    "../../contracts/src/artifacts/target/wonderland_token/token_contract-Token.json"
  )
  const artifact = loadContractArtifact((artifactJson as any).default ?? (artifactJson as any))

  console.log(`[smoke] deploying wonderland Token (constructor_with_minter)...`)
  const deployment = Contract.deploy(
    wallet as any,
    artifact,
    ["SmokeToken", "SMK", 18, alice, alice],
    "constructor_with_minter",
  )
  const deployed = await deployment.send({ from: alice, fee } as any)
  const token = (deployed as any).contract ?? (await (deployed as any).deployed())
  const tokenAddress = token.address
  console.log(`[smoke] token ${tokenAddress.toString()}`)

  console.log(`[smoke] mint_to_private ${MINT} to alice...`)
  await token.methods.mint_to_private(alice, MINT).send({ from: alice, fee } as any)

  console.log(`[smoke] PROVEN private transfer alice -> bob (${SEND})...`)
  const t0 = Date.now()
  const sent = await token.methods
    .transfer_private_to_private(alice, bob, SEND, 0)
    .send({ from: alice, fee } as any)
  const dt = Date.now() - t0
  const txHash = (sent as any)?.txHash?.toString?.() ?? (sent as any)?.txHash ?? "(sent)"
  console.log(`[smoke] transfer landed: tx=${txHash}`)
  console.log(`[smoke] client prove+send took ${dt} ms (multi-second ⇒ real proof)`)

  const balAliceRaw: any = await token.methods.balance_of_private(alice).simulate({ from: alice })
  const balBobRaw: any = await token.methods.balance_of_private(bob).simulate({ from: bob })
  const balAlice = BigInt(balAliceRaw?.result ?? balAliceRaw)
  const balBob = BigInt(balBobRaw?.result ?? balBobRaw)
  console.log(`[smoke] balances — alice=${balAlice} bob=${balBob} (expect ${MINT - SEND} / ${SEND})`)

  const ok = balAlice === MINT - SEND && balBob === SEND
  console.log(ok ? `[smoke] ✅ v5 CLIENT PROVING WORKS in Node` : `[smoke] ❌ balances unexpected`)
  process.exit(ok ? 0 : 2)
}

main().catch((e) => {
  console.error(`[smoke] ❌ failed:`, e)
  process.exit(1)
})

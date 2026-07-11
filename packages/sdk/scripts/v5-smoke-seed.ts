/**
 * v5 proving smoke (throwaway): seed a vanilla token for the on-device chonk send.
 *
 * Deploys the in-repo wonderland Token on the local v5 sandbox, PUBLISHES its
 * instance (so the app's PXE can fetch it by address), and mints a large private
 * balance to the app's account address — all fee-paid by the canonical
 * SponsoredFPC, zero oxide. Prints the token + minter addresses for the U6 app
 * wiring (hardcoded override + registerSender).
 *
 * The mobile test account's key is random per install, so the app address must
 * come from the device boot log — pass it in:
 *   SMOKE_APP_ADDRESS=0x... pnpm -C packages/sdk exec tsx scripts/v5-smoke-seed.ts
 *
 * With no SMOKE_APP_ADDRESS it mints to genesis `bob` as a mechanics dry-run.
 * The app confirms discoverability itself (U6: the send screen shows the balance) —
 * a Node PXE can't read the app's private balance without the app's keys.
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { Contract } from "@aztec/aztec.js/contracts"
import { publishInstance } from "@aztec/aztec.js/deployment"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

import { ObsidionWalletTest } from "../src/obsidion/ObsidionWalletTest.js"
import {
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
} from "../src/feePaymentMethod/sponsored_fpc.js"
import { ContractService, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION, Network } from "@obsidion/contracts"

const NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
// Large balance so a small on-screen send (SDK scales the display amount ×10^6)
// stays well under it without patching the mobile amount surface.
const MINT = 1_000_000n * 1_000_000n

async function main() {
  console.log(`[seed] connecting to node ${NODE_URL}`)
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
  const minter = accounts[0]!.getAddress()

  const appAddress = process.env.SMOKE_APP_ADDRESS
    ? AztecAddress.fromStringUnsafe(process.env.SMOKE_APP_ADDRESS)
    : accounts[1]!.getAddress()
  console.log(`[seed] minter ${minter.toString()}`)
  console.log(`[seed] recipient (app) ${appAddress.toString()}`)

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
  // Price against a generous max fee, not the floor. The sandbox block base fee sits well above
  // `getCurrentMinFees` under accumulated mana, and the sequencer drops any tx priced below it as
  // "insufficient fee per gas" (surfaced to the client as "Tx dropped by P2P node"). The FPC
  // sponsors unconditionally, so the high cap costs nothing beyond the actual base fee.
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: new GasFees(1_000_000_000_000n, 1_000_000_000_000n),
    gasLimits: Gas.from({ daGas: 235623, l2Gas: 6540000 }),
  })
  const fee = { paymentMethod: await getSponsoredFeePaymentMethod(wallet.pxe), gasSettings }

  const artifactJson = await import(
    "../../contracts/src/artifacts/target/wonderland_token/token_contract-Token.json"
  )
  const artifact = loadContractArtifact((artifactJson as any).default ?? (artifactJson as any))

  // Let a tx MINE before the next same-account tx: this wallet's send() resolves
  // at submission, not mining, and a tx built against an un-mined predecessor
  // reuses its fee nullifier so the node rejects it ("Existing nullifier").
  // Slots are 24s (AZTEC_SLOT_DURATION), so 30s clears one.
  const mine = () => new Promise((r) => setTimeout(r, 30_000))

  let token: any
  let tokenAddress: any
  const existing = process.env.SMOKE_EXISTING_TOKEN
  if (existing) {
    // Finish a token whose deploy already landed but whose mint failed: attach to
    // the on-chain instance and mint, skipping the (duplicate-class) redeploy.
    console.log(`[seed] attaching to existing token ${existing}`)
    token = await Contract.at(AztecAddress.fromStringUnsafe(existing), artifact, wallet as any)
    tokenAddress = token.address
  } else {
    console.log(`[seed] deploying wonderland Token (constructor_with_minter)...`)
    const deployment = Contract.deploy(
      wallet as any,
      artifact,
      ["SmokeToken", "SMK", 18, minter, minter],
      "constructor_with_minter",
    )
    const deployed = await deployment.send({ from: minter, fee } as any)
    token = (deployed as any).contract ?? (await (deployed as any).deployed())
    tokenAddress = token.address
    console.log(`[seed] token ${tokenAddress.toString()}`)
    await mine()

    // Publish the instance publicly so the app's PXE can Contract.at(address).
    const instance = await deployment.getInstance()
    await publishInstance(wallet as any, instance).send({ from: minter, fee } as any)
    console.log(`[seed] instance published`)
    await mine()
  }

  console.log(`[seed] mint_to_private ${MINT} to app...`)
  await token.methods.mint_to_private(appAddress, MINT).send({ from: minter, fee } as any)
  await mine()
  console.log(`[seed] mint submitted + mined`)

  console.log(`\n[seed] DONE — wire these into U6:`)
  console.log(`[seed]   token   = ${tokenAddress.toString()}`)
  console.log(`[seed]   minter  = ${minter.toString()}`)
  process.exit(0)
}

main().catch((e) => {
  console.error(`[seed] ❌ failed:`, e)
  process.exit(1)
})

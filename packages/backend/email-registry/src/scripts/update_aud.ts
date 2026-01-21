// This would need the Fee Wallet which includes the ObsidionDeployerFPC, this is the admin.

import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { EmailRegistryServer } from "../../../../aztec-contracts/src/email/EmailRegistryServer.js"
import { placeholder } from "./placeholder.js"

// TODO: implement it first with the test account, then will use the fee wallet.


async function main(): Promise<void> {
  const aud = process.argv[2] || process.env.AUD
  const networkId = process.env.NETWORK_ID || "1"
  const backendUrl = process.env.BACKEND_URL || "http://localhost:3000"

  if (!aud || !networkId || !backendUrl) {
    console.error("Aud, networkId and backendUrl are required")
    process.exit(1)
  }

  // TODO: This will be replaced by the fee wallet, which we will initialize
  const { wallet, adminAccount } = await placeholder()

  const emailRegistry = new EmailRegistryServer(wallet as unknown as ObsidionWallet, adminAccount, backendUrl, networkId)

  try {
    await emailRegistry.addAudToContract(aud)
  } catch (error) {
    console.error("Error adding aud to contract:", error)
    process.exit(1)
  }
  console.log("Aud added to contract")
  process.exit(0)
}


main().catch((error) => {
  console.error("Error:", error)
  process.exit(1)
})

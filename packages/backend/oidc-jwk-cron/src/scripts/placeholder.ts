import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import type { Account } from "@aztec/aztec.js/account"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  Network,
} from "@obsidion/sdk"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"

interface Placeholder {
  wallet: ObsidionWalletBackend
  adminAccount: Account
  contractService: ContractService
}

export async function placeholder(): Promise<Placeholder> {
  const nodeUrl = process.env.AZTEC_NODE_URL || AZTEC_NODE_URL
  const secretKey = process.env.ADMIN_SECRET_KEY
  if (!secretKey) {
    throw new Error("ADMIN_SECRET_KEY environment variable is required")
  }

  const node = createAztecNodeClient(nodeUrl)
  const wallet = await ObsidionWalletBackend.create(node)

  const { account: adminAccount } = await wallet.createAdminAccount(
    Fr.fromHexString(secretKey),
    Fr.ONE,
    Fq.random(),
  )
  console.log(`Admin account: ${adminAccount.getAddress().toString()}`)

  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX)

  ContractService.resetInstance()

  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
    },
  )

  return { wallet, adminAccount, contractService }
}

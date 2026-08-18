// Shared boot for the one-shot operator scripts: wallet + admin account + a ContractService
// resolving THIS tier's addresses, plus fee options. Mirrors jwk-cron's resolution — NETWORK
// picks the network, AZTEC_NODE_URL/ADDRESS_REGISTRY_URL point at the tier, and off-sandbox
// txs pay via the PasswordFPC (never the drainable SponsorFPC).
import { Fr } from "@aztec/aztec.js/fields"
import type { Account } from "@aztec/aztec.js/account"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  Network,
  PasswordFPCPaymentMethod,
  createNode,
} from "@obsidion/sdk"
import { AZTEC_NODE_URL, NETWORK } from "../utils/constants.js"
import { resolvePasswordFpc } from "../../../src/fpc/resolvePasswordFpc.js"
import { assertFpcPassword } from "../../../src/secrets/assertFpcPassword.js"
import { getDeployAdminAccount } from "../../../src/adminAccount.js"

interface Placeholder {
  wallet: ObsidionWalletBackend
  adminAccount: Account
  contractService: ContractService
  networkId: string
  /** PasswordFPC fees off-sandbox; undefined = the wallet's sandbox defaults. */
  sendOptions?: SendInteractionOptions
}

export async function placeholder(): Promise<Placeholder> {
  const secretKey = process.env.ADMIN_SECRET_KEY
  if (!secretKey) {
    throw new Error("ADMIN_SECRET_KEY environment variable is required")
  }

  const network = NETWORK as Network
  console.log(`Network: ${network}, node: ${AZTEC_NODE_URL}`)

  const node = createNode(AZTEC_NODE_URL, process.env.AZTEC_NODE_API_KEY)
  const wallet = await ObsidionWalletBackend.create(node, {
    proverEnabled: network !== Network.SANDBOX,
  })
  const adminAccount = await getDeployAdminAccount(wallet, Fr.fromString(secretKey))
  console.log(`Admin account: ${adminAccount.getAddress().toString()}`)

  const blockHash = (await wallet.node.getBlock(BlockNumber(1)))?.hash
  const networkId = blockHash ? BigInt(blockHash.toString()).toString() : ""

  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network)

  ContractService.resetInstance()

  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    network,
    {
      useHardcodedArtifact: true,
    },
    // Tier registry URL. Without it ContractService falls back to the @obsidion/core constants
    // default and resolves the WRONG tier's contracts.
    process.env.ADDRESS_REGISTRY_URL,
  )
  await contractService.fetchAddressesForRegistry()

  let sendOptions: SendInteractionOptions | undefined
  if (network !== Network.SANDBOX) {
    const fpcPassword = assertFpcPassword()
    const { address: passwordFpcAddress } = await resolvePasswordFpc(
      { contractService, node: wallet.node, pxe: wallet.pxe },
      fpcPassword,
    )
    const gasSettings = GasSettings.fallback({
      maxFeesPerGas: await wallet.node.getCurrentMinFees(),
      gasLimits: Gas.from((await wallet.node.getNodeInfo()).txsLimits.gas),
    })
    sendOptions = {
      from: adminAccount.getAddress(),
      fee: {
        paymentMethod: new PasswordFPCPaymentMethod(fpcPassword, passwordFpcAddress, gasSettings),
        gasSettings,
      },
    }
  }

  return { wallet, adminAccount, contractService, networkId, sendOptions }
}

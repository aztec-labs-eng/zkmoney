// Shared boot for the one-shot operator scripts: wallet + admin account + a ContractService
// resolving THIS tier's addresses, plus fee options. Resolution is jwk-cron's own — the same
// profile document, through the same resolveProfileBoot — so a script can never act on a
// different tier than the cron it operates on. Off-sandbox txs pay via the PasswordFPC (never
// the drainable SponsorFPC).
import { createAztecNodeClient } from "@aztec/aztec.js/node"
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
} from "@obsidion/sdk"
import { NETWORK } from "../utils/constants.js"
import { resolveProfileBoot } from "../profileBoot.js"
import { resolvePasswordFpc } from "../../../src/fpc/resolvePasswordFpc.js"
import { assertFpcPassword } from "../../../src/secrets/assertFpcPassword.js"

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

  const boot = await resolveProfileBoot({
    CONFIG_PROFILE_URL: process.env.CONFIG_PROFILE_URL,
    CONFIG_EXPECTED_PROFILE_ID: process.env.CONFIG_EXPECTED_PROFILE_ID,
    NETWORK,
  })
  const network = NETWORK as Network
  const nodeUrl = boot.nodeUrl
  console.log(`Network: ${network}, node: ${nodeUrl}`)

  const node = createAztecNodeClient(nodeUrl)
  const wallet = await ObsidionWalletBackend.create(node, {
    proverEnabled: network !== Network.SANDBOX,
  })
  const adminAccount = await wallet.getAdminAccount(Fr.fromString(secretKey), Fr.ONE)
  console.log(`Admin account: ${adminAccount.getAddress().toString()}`)

  const blockHash = (await wallet.node.getBlock(BlockNumber(1)))?.hash
  const networkId = blockHash ? BigInt(blockHash.toString()).toString() : ""

  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network)

  ContractService.resetInstance()

  const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, network, {
    useHardcodedArtifact: true,
    source: "profile",
    config: boot.snapshot,
  })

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

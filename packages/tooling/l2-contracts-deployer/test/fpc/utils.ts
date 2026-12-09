import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { createAztecNodeClient, type AztecNode } from "@aztec-labs/aztec.js/node"
import type { FeeJuiceContract } from "@aztec-labs/noir-contracts.js/FeeJuice"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import {
  ContractService,
  DepositContract,
  Network,
  NodeContractServiceStorage,
} from "@obsidion/sdk"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
} from "@obsidion/core/constants"
import { FPCDeployer } from "../../src/fpc/FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "../../src/fpc/FeeJuiceBridgeHandler.js"

/**
 * The L1 key these suites bridge and mint with. Not anvil #0: the sandbox sequencer publishes from
 * it, and the sdk FPC files run beside these suites.
 */
export const FPC_TEST_L1_ACCOUNT_INDEX = 3

export interface FeesTestHarnessOptions {
  sponsoredFpcAddress?: string
}

export interface FeesTestHarness {
  node: AztecNode
  wallet: ObsidionWalletTest
  accounts: BaseAccount[]
  deployerAccount: BaseAccount
  recipientAccount: BaseAccount
  contractService: ContractService
  fpcDeployer: FPCDeployer
}

export interface FeesTestHarnessWithBridge extends FeesTestHarness {
  bridgeHandler: FeeJuiceBridgeHandler
  feeJuiceContract: FeeJuiceContract
}

export async function setupFeesTestHarness(
  options: FeesTestHarnessOptions = {},
): Promise<FeesTestHarness> {
  const node = createAztecNodeClient(AZTEC_NODE_URL)
  // Its own store: files run side by side, each against its own chain.
  const wallet = await ObsidionWalletTest.create(
    node,
    { dataDirectory: `pxe-fpc-${process.pid}-${Math.random().toString(16).slice(2, 10)}` },
    undefined,
    {
      contractService: (node, pxe) =>
        new ContractService(
          new NodeContractServiceStorage(Network.SANDBOX),
          node,
          pxe,
          Network.SANDBOX,
          {
            source: "local-ledger",
          },
        ),
    },
  )
  const contractService = wallet.contractService

  const accountsData = await getInitialTestAccountsData()
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      const manager = await wallet.createSchnorrAccount(
        accountData.secret,
        accountData.salt,
        accountData.signingKey,
        accountData.type,
      )
      const completeAddress = await manager.getCompleteAddress()
      return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
    }),
  )
  const deployerAccount = accounts[0]
  const recipientAccount = accounts[1]
  if (!deployerAccount || !recipientAccount) {
    throw new Error("Expected at least two initial Aztec test accounts")
  }

  const fpcDeployer = new FPCDeployer(wallet as unknown as ObsidionWalletBackend)

  // The test wallet pays every send that names no fee payer through Aztec's SponsoredFPC, which
  // it finds only once the PXE knows it: the bridge's claim is one such send.
  await fpcDeployer.registerAndGetExistingSponsoredFPC(
    options.sponsoredFpcAddress ?? process.env.SPONSORED_FPC_ADDRESS,
  )

  const harness: FeesTestHarness = {
    node,
    wallet,
    accounts,
    deployerAccount,
    recipientAccount,
    contractService,
    fpcDeployer,
  }

  return harness
}

/** v5 `GasSettings.fallback` requires network `gasLimits` (reads `daGas` from it). */
export async function getSandboxGasSettings(
  node: AztecNode,
  maxFeesMultiplier = 1.5,
): Promise<GasSettings> {
  const [fees, { txsLimits }] = await Promise.all([node.getCurrentMinFees(), node.getNodeInfo()])
  return GasSettings.fallback({
    gasLimits: Gas.from(txsLimits.gas),
    maxFeesPerGas: fees.mul(maxFeesMultiplier),
  })
}

/** Small, cheap contract deploy for fee tests. */
export async function deployDepositContract(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  sendOptions?: SendInteractionOptions,
): Promise<DepositContract> {
  const preArtifact = await import(
    "../../../../contracts/src/artifacts/target/deposit/deposit_contract-Deposit.json"
  )
  const artifact = loadContractArtifact(preArtifact as unknown as NoirCompiledContract)
  const result = await DepositContract.deploy(wallet, artifact).send(sendOptions ?? { from })
  return ((result as { contract?: DepositContract }).contract ?? result) as DepositContract
}

export async function setupFeesTestHarnessWithBridge(
  options: FeesTestHarnessOptions = {},
): Promise<FeesTestHarnessWithBridge> {
  const harness = await setupFeesTestHarness(options)
  const l1RpcUrl = L1_RPC_URL.LOCAL
  const l1ChainId = L1_CHAIN_ID.LOCAL
  const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
    ANVIL_TEST_MNEMONIC,
    FPC_TEST_L1_ACCOUNT_INDEX,
    l1RpcUrl,
    l1ChainId,
  )
  const bridgeHandler = new FeeJuiceBridgeHandler(
    harness.wallet as unknown as ObsidionWalletBackend,
    l1Client,
    l1RpcUrl,
    l1ChainId,
  )
  const feeJuiceContract = await bridgeHandler.getFeeJuiceContractL2()

  console.log("Bridging service initialized")

  return {
    ...harness,
    bridgeHandler,
    feeJuiceContract,
  }
}

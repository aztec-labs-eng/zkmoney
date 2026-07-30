import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Logger } from "@aztec/foundation/log"
import { type Wallet } from "@aztec/aztec.js/wallet"
import { AztecNode } from "@aztec/aztec.js/node"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Contract, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { BaseAccount, NO_FROM } from "@aztec/aztec.js/account"
import { ContractInitializationStatus } from "@aztec/aztec.js/wallet"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  ContractService,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  NodeContractServiceStorage,
  TokenContract,
  CONTRACT_SERVICE_VERSION,
  ObsidionAccount,
  EcdsaK256AlphaAuthProvider,
  Network,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { assert } from "ts-essentials"
import dotenv from "dotenv"
import { PXE } from "@aztec/pxe/server"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { SANDBOX_URL } from "./constants.js"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { ensurePublicChecksPublished } from "./standardContracts.js"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { waitForTx } from "@aztec/aztec.js/node"
dotenv.config()

// SDK unit tests use `wonderland_token` as the test ERC20-equivalent rather
// than the production `oxide_token_contract`. OxideToken's PXE-side
// `validate_note` requires the full TEE flow (signer registered on L2,
// signed notes, DA capsules) — without it, every minted note is dropped
// during discovery and `_subtract_balance` reports zero. These tests are
// about entrypoint / FPC / paylink logic, not the bridge token, so the
// realistic-but-TEE-free wonderland_token is the right substrate.
// WARNING: wonderland_token's ~54KB public bytecode exceeds the SANDBOX's
// per-tx DA gas cap for class publication, so on sandbox it can no longer
// deploy — sandbox suites use the bridge token via the TEE-portal stack in
// `assertedTokenOxideSandbox.ts` instead. Kept for the testnet suites, whose
// mainnet-like geometry admits larger txs.
const getTokenArtifact = async () => {
  const artifactJson = await import(
    "../../../contracts/src/artifacts/target/wonderland_token/token_contract-Token.json"
  )

  const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
  return artifact
}

// const getDripperArtifact = async () => {
//   // const artifactJson = await import("../../src/artifacts/target/dripper/dripper-Dripper.json")
//   // const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
//   const artifact = (await import("@defi-wonderland/aztec-standards/current/artifacts/Dripper.js"))
//     .DripperContractArtifact
//   return artifact
// }

export interface TestSetupResult {
  node: AztecNode
  pxe: PXE
  wallet: ObsidionWalletTest
  accounts: BaseAccount[]
  /** Secret keys corresponding to each account (same order as `accounts`). */
  secretKeys: Fr[]
  contractService: ContractService
  /** Use this for direct contract.methods.foo() calls that aren't going through services */
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
}

export const setupTest = async (): Promise<TestSetupResult> => {
  const node = createAztecNodeClient(SANDBOX_URL)
  const wallet = await ObsidionWalletTest.create(node)
  const accountsData = await getInitialTestAccountsData()
  const secretKeys: Fr[] = []
  const managers = await Promise.all(
    accountsData.map(async (accountData) => {
      secretKeys.push(accountData.secret)
      return wallet.createSchnorrAccount(
        accountData.secret,
        accountData.salt,
        accountData.signingKey,
        accountData.type,
      )
    }),
  )
  const accounts = await Promise.all(
    managers.map(
      async (manager) =>
        manager.getAccountContract().getAccount(await manager.getCompleteAddress()) as BaseAccount,
    ),
  )
  // Register all accounts with the wallet at once
  await wallet.setAccounts(accounts)

  // Sandbox tests never have an address-registry backend running, so registry
  // fetches just emit noisy `ECONNREFUSED` stderr before falling back to local
  // artifacts. Default to local artifacts here (testnet's setup does the same
  // — see test/testnet/setupTestnet.ts:130-131). Honor `USE_LOCAL_ARTIFACT`
  // for compatibility with anyone explicitly opting out.
  const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT !== "false"
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX)

  // clear the contract service instance if exits
  ContractService.resetInstance()

  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    {
      useHardcodedArtifact: isLocalArtifact,
      useLocalArtifactForToken: isLocalArtifact,
    },
    // addressRegistryURL: "" disables `fetchAddressesForRegistry` (the
    // useHardcodedArtifact flag above only affects artifact loading; it does
    // NOT short-circuit the registry HTTP fetch on getContractAddress paths).
    // Sandbox tests have no address-registry backend running, so default to
    // "" and skip the network call entirely.
    "",
  )

  const sponsoredFPCInstance = await getSponsoredFPCInstance()

  console.log("registering sponsored fpc contract...")
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(sponsoredFPCInstance)

  // Get fee payment method for direct contract method calls (not going through services)
  const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  // Non-initializerless Schnorr accounts need an on-chain deploy before their
  // first tx. Initializerless fixtures were seeded locally by createSchnorrAccount.
  const { txsLimits } = await node.getNodeInfo()
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: await node.getCurrentMinFees(),
    gasLimits: Gas.from(txsLimits.gas),
  })
  for (const [i, manager] of managers.entries()) {
    if (accountsData[i]?.type === "schnorr_initializerless") continue
    const address = manager.address
    const meta = await wallet.getContractMetadata(address)
    if (meta.initializationStatus === ContractInitializationStatus.INITIALIZED) continue
    const instance = await manager.getInstance()
    const deployMethod = await manager.getDeployMethod()
    // Object-first assignment so TS's excess-property check accepts
    // `universalDeploy` (runtime-honored, absent from the declared type).
    const deploySendOptions = {
      from: NO_FROM,
      universalDeploy: true,
      contractAddressSalt: instance.salt,
      fee: { paymentMethod: sponsoredFeePaymentMethod, gasSettings },
    }
    await deployMethod.send(deploySendOptions)
  }

  // Paylink deposit/claim call the canonical PublicChecks contract; a fresh sandbox doesn't have it.
  await ensurePublicChecksPublished(wallet, accounts[0]!.getAddress())

  return {
    node,
    pxe: wallet.pxe,
    wallet,
    accounts,
    secretKeys,
    contractService,
    sponsoredFeePaymentMethod,
  }
}

/**
 * Setup an additional PXE that shares the same node.
 * Useful for two-PXE testing scenarios (e.g., user PXE + admin PXE).
 *
 * @param node - The shared AztecNode from the primary setup
 * @param dataDirectory - Optional unique data directory (defaults to pxe-{timestamp})
 */
export const setupAdditionalPXE = async (
  node: AztecNode,
  dataDirectory?: string,
): Promise<{
  wallet: ObsidionWalletTest
  accounts: BaseAccount[]
  /** Secret keys corresponding to each account (same order as `accounts`). */
  secretKeys: Fr[]
  /** Use this for direct contract.methods.foo() calls that aren't going through services */
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
}> => {
  // Create a new PXE with a unique data directory
  const wallet = await ObsidionWalletTest.create(node, {
    dataDirectory: dataDirectory ?? `pxe-${Date.now()}`,
  })

  // Get initial test accounts - create all three accounts for flexibility
  const accountsData = await getInitialTestAccountsData()
  const secretKeys: Fr[] = []
  const accounts = await Promise.all(
    accountsData.map(async (accountData) => {
      secretKeys.push(accountData.secret)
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
  // Register all accounts with the wallet at once
  await wallet.setAccounts(accounts)

  // Register sponsored FPC
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(sponsoredFPCInstance)

  // Get fee payment method for direct contract method calls (not going through services)
  const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  await ensurePublicChecksPublished(wallet, accounts[0]!.getAddress())

  return {
    wallet,
    accounts,
    secretKeys,
    sponsoredFeePaymentMethod,
  }
}

export const compBigIntArrayAndBuffer = (bgArray: bigint[], buffer: Buffer) => {
  const strArray1 = bgArray.map((bigint) => bigint.toString())
  const strArray2 = Array.from(buffer).map((value) => value.toString())

  console.log("strArray1: ", strArray1)
  console.log("strArray2: ", strArray2)

  let result = true
  for (let i = 0; i < strArray1.length; i++) {
    if (strArray1[i] != strArray2[i]) {
      result = false
    }
  }

  return result
}

export async function deployTestToken(
  adminWallet: ObsidionWalletTest,
  adminAddress: AztecAddress,
  minterAddress: AztecAddress,
  recipientAddress: AztecAddress,
  initialAdminBalance: bigint,
  logger?: Logger,
  name: string = "Test Token",
  symbol: string = "TT",
  decimals: bigint = 18n,
  options?: SendInteractionOptions,
) {
  console.log("deploying token contract...")
  if (logger) {
    logger.info(`Deploying Token contract...`)
  }

  const sendOptions = options ?? (await adminWallet.getDefaultSendOptions(adminAddress))

  const tokenArtifact = await getTokenArtifact()

  const deployment = Contract.deploy(
    adminWallet,
    tokenArtifact,
    [name, symbol, decimals, minterAddress, adminAddress],
    "constructor_with_minter",
  )

  console.log("deployment created")

  let contract: TokenContract
  try {
    const deployResult = await deployment.send(sendOptions)
    contract = deployResult.contract as TokenContract
  } catch (err) {
    console.error("DEPLOY SEND FAILED\n", err instanceof Error ? err.stack : err)
    throw err
  }

  console.log("contract deployed")

  if (initialAdminBalance > 0n) {
    console.log("minting tokens to private")
    // Minter is minting to herself so contract as minter is the same as contract as recipient
    await mintTokensToPrivate(
      contract,
      adminWallet,
      recipientAddress,
      initialAdminBalance,
      sendOptions,
    )
  }

  if (logger) {
    logger.info("L2 contract deployed")
  }

  return { contract, instance: await deployment.getInstance(), artifact: tokenArtifact }
}

export async function mintTokensToPrivate(
  token: Contract,
  minterWallet: Wallet,
  recipient: AztecAddress,
  amount: bigint,
  options: SendInteractionOptions,
) {
  const tokenArtifact = await getTokenArtifact()
  const tokenAsMinter: TokenContract = (await Contract.at(
    token.address,
    tokenArtifact,
    minterWallet,
  )) as TokenContract
  assert(tokenAsMinter, "Token contract not found")
  if (!tokenAsMinter.methods) {
    throw new Error("Token contract methods not available")
  }

  await (tokenAsMinter.methods as any).mint_to_private(recipient, amount).send(options)
}

/**
 * Wait for a paylink deposit's tx to land on-chain after
 * `PaylinkService.createPaylinkContract` returns.
 *
 * createPaylinkContract submits via `wallet.sendTx({ wait: NO_WAIT })` (the
 * cancel-tx PR2 design — keeps the synth row in MINING + canShowCancel=true
 * during the mempool window so on-chain cancel can race). Tests that
 * immediately call `claimPaylink` / `refundPaylink` need to wait for the
 * deposit to actually mine, otherwise `PaylinkService.consumeNote` calls
 * `node.getTxEffect(depositTxHash)` and gets undefined, throwing
 * "No tx effect data found".
 */
export async function waitForPaylinkDepositMined(
  node: AztecNode,
  paylinkParams: { txHash: string },
): Promise<void> {
  const txHash = new TxHash(Fr.fromString(paylinkParams.txHash))
  await waitForTx(node, txHash)
}

export function calculateTotalGates(profileResult: any): number {
  let totalGates = 0

  if (profileResult && profileResult.executionSteps) {
    for (const step of profileResult.executionSteps) {
      if (step.gateCount) {
        totalGates += step.gateCount
      }
    }
  }

  return totalGates
}

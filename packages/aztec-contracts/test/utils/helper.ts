import { expect } from "vitest"
import {
  AztecAddress,
  createPXEClient,
  deriveMasterIncomingViewingSecretKey,
  Fr,
  GrumpkinScalar,
  PXE,
  Logger,
  type Wallet,
  createLogger,
  EthAddress,
  AztecNode,
  L1FeeJuicePortalManager,
  AccountWallet,
  createAztecNodeClient,
  AccountManager,
  Contract,
  waitForPXE,
  loadContractArtifact,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import type { AztecNodeAdmin } from "@aztec/stdlib/interfaces/client"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { getSchnorrAccount, SchnorrAccountContract } from "@aztec/accounts/schnorr"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import {
  createEthereumChain,
  createExtendedL1Client,
  type ExtendedViemWalletClient,
} from "@aztec/ethereum"
import { mnemonicToAccount } from "viem/accounts"
import {
  FeeJuicePortalTestingHarnessFactory,
  GasBridgingTestHarness,
} from "../aztec/gas_portal_test_harness.js"
import { ContractService, TokenContract, getSponsoredFeePaymentMethod } from "../../src/index.js"
import { assert } from "ts-essentials"
import dotenv from "dotenv"
dotenv.config()

// Local imports
const getTokenArtifact = async () => {
  if (process.env.USE_LOCAL_ARTIFACT === "true") {
    const artifactJson = await import(
      "../../src/artifacts/target/wonderland_token/token_contract-Token.json"
    )

    const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
    return artifact
  } else {
    const artifact = await import(
      "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"
    )
    return artifact.TokenContractArtifact
  }
}

const getDripperArtifact = async () => {
  // const artifactJson = await import("../../src/artifacts/target/dripper/dripper-Dripper.json")
  // const artifact = loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
  const artifact = (
    await import("@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper.js")
  ).DripperContractArtifact
  return artifact
}

export const getContractService = (
  pxe: PXE,
  node: AztecNode,
  obsidionDeployerFPC?: AztecAddress,
) => {
  const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"

  const contractService = ContractService.getInstance(node, pxe, "sandbox", {
    useHardcodedArtifact: isLocalArtifact,
    useLocalArtifactForToken: isLocalArtifact,
  })

  if (obsidionDeployerFPC) {
    contractService.setContractAddress("obsidionDeployerFPC", obsidionDeployerFPC)
  }

  return contractService
}

const MNEMONIC = "test test test test test test test test test test test junk"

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

//make the PXE URL dynamic for multiple PXEs running on the same machine
//can make the node instance later
export const setupSandbox = async (pxeUrl: string): Promise<PXE> => {
  const pxe = createPXEClient(pxeUrl)
  // const aztecNode = await createAztecNodeClient(PXE_URL)
  await waitForPXE(pxe)
  return pxe
}

export const createAztecNode = async (pxeUrl: string): Promise<AztecNode> => {
  const aztecNode = await createAztecNodeClient(pxeUrl)
  return aztecNode
}

export const createAccountWithoutSecretKey = async (pxe: PXE) => {
  // Generate a new secret key for each wallet
  const secretKey = Fr.random()
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SchnorrAccountContract(encryptionPrivateKey)

  // Use the AccountManager.create static factory method with optional salt
  const account = await AccountManager.create(pxe, secretKey, accountContract)

  // Register the account and get the wallet
  const wallet = await account.register() // Returns AccountWalletWithSecretKey

  console.log("registered account")
  return wallet
}

export const createAccount = async (pxe: PXE) => {
  // Generate a new secret key for each wallet
  const secretKey = Fr.random()
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)

  // Create a new AccountManager instance
  const account = await AccountManager.create(pxe, secretKey, accountContract)

  // Register the account and get the wallet
  const wallet = await account.register() // Returns AccountWalletWithSecretKey

  console.log("registered account")
  return { wallet, secretKey }
}

export const getAccount = async (pxe: PXE, secretKey: Fr) => {
  // Generate a new secret key for each wallet
  const encryptionPrivateKey = deriveMasterIncomingViewingSecretKey(secretKey)
  const accountContract = new SingleKeyAccountContract(encryptionPrivateKey)

  // Create a new AccountManager instance
  const account = await AccountManager.create(pxe, secretKey, accountContract)

  // Register the account and get the wallet
  const wallet = await account.register() // Returns AccountWalletWithSecretKey
  return wallet
}

export const createSchnorrAccount = async (pxe: PXE) => {
  const secretKey = Fr.random()
  const signingPrivateKey = GrumpkinScalar.random()
  const wallet = (await getSchnorrAccount(pxe, secretKey, signingPrivateKey)).waitSetup()

  return { wallet, secretKey }
}

//token utils

export async function deployToken(
  adminWallet: Wallet,
  initialAdminBalance: bigint,
  logger: Logger | undefined,
  name: string,
  symbol: string,
  decimals: number,
  pxe: PXE,
) {
  if (logger) {
    logger.info(`Deploying Token contract...`)
  }

  const tokenArtifact = await getTokenArtifact()

  const deployment = Contract.deploy(
    adminWallet,
    tokenArtifact,
    [
      name,
      symbol,
      decimals,
      adminWallet.getAddress(),
      adminWallet.getAddress(),
      adminWallet.getAddress(),
    ],
    "constructor_with_minter",
  )
  const tokenInstance = await deployment.getInstance()
  const artifact = tokenArtifact

  // Create payment method using feeMan parameter
  const paymentMethod = await getSponsoredFeePaymentMethod(pxe)

  const contract = await deployment
    .send({ from: adminWallet.getAddress(), fee: { paymentMethod } })
    .deployed()

  if (initialAdminBalance > 0n) {
    // Minter is minting to herself so contract as minter is the same as contract as recipient
    await mintTokensToPrivate(
      contract,
      adminWallet,
      adminWallet.getAddress(),
      initialAdminBalance,
      pxe,
    )
  }

  if (logger) {
    logger.info("L2 contract deployed")
  }

  return { contract, instance: tokenInstance, artifact }
}

export async function mintTokensToPrivate(
  token: Contract,
  minterWallet: Wallet,
  recipient: AztecAddress,
  amount: bigint,
  pxe: PXE,
) {
  const tokenArtifact = await getTokenArtifact()
  const tokenAsMinter = await Contract.at(token.address, tokenArtifact, minterWallet)
  assert(tokenAsMinter, "Token contract not found")
  if (!tokenAsMinter.methods) {
    throw new Error("Token contract methods not available")
  }
  const from = minterWallet.getAddress() // we are setting from to minter here because of TODO(#9887)
  const paymentMethod = await getSponsoredFeePaymentMethod(pxe)
  const mintTx = await (tokenAsMinter.methods as any)
    .mint_to_private(from, recipient, amount)
    .send({ from, fee: { paymentMethod } })
    .wait()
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

export async function expectTokenBalance(
  wallet: Wallet,
  token: TokenContract,
  owner: AztecAddress,
  expectedBalance: bigint,
  logger: Logger,
) {
  const tokenArtifact = await getTokenArtifact()
  // Then check the balance
  const contractWithWallet = await TokenContract.at(token.address, tokenArtifact, wallet)
  const balance = await contractWithWallet.methods
    .balance_of_private(owner)
    .simulate({ from: owner })
  logger.info(`Account ${owner} balance: ${balance}`)
  expect(balance).toBe(expectedBalance)
}

export class FeesTest {
  public feeJuiceBridgeTestHarness!: GasBridgingTestHarness
  public feeJuiceContract!: FeeJuiceContract
  public logger: Logger
  public coinbase!: EthAddress
  public pxe!: PXE
  public l1Client!: ExtendedViemWalletClient
  public feeJuiceAddress!: AztecAddress
  public aliceWallet!: AccountWallet
  public aztecNode!: AztecNode
  public sequencerAddress!: AztecAddress
  public aliceAddress!: AztecAddress

  constructor() {
    this.logger = createLogger(`fee_test`)
  }

  async initialize(
    pxe: PXE,
    _aztecNode: AztecNode,
    l1RpcUrl: string,
    _chainId: number,
    aliceWallet: AccountWallet,
  ) {
    this.pxe = pxe
    this.aliceWallet = aliceWallet
    // Create L1 clients
    const l1Clients = createExtendedL1Client(
      [l1RpcUrl],
      mnemonicToAccount(MNEMONIC, { addressIndex: 0 }),
      createEthereumChain([l1RpcUrl], _chainId).chainInfo,
    )

    // Get protocol contract addresses from PXE
    const { protocolContractAddresses } = await this.pxe.getPXEInfo()
    this.feeJuiceAddress = protocolContractAddresses.feeJuice

    this.feeJuiceBridgeTestHarness = await FeeJuicePortalTestingHarnessFactory.create({
      aztecNode: this.aztecNode,
      aztecNodeAdmin: this.aztecNode as unknown as AztecNodeAdmin,
      pxeService: pxe,
      l1Client: l1Clients,
      wallet: this.aliceWallet,
      logger: this.logger,
    })

    // Initialize FeeJuice contract instance with the wallet
    this.feeJuiceContract = await FeeJuiceContract.at(this.feeJuiceAddress, this.aliceWallet)
  }

  async bridgeFeeJuiceOnL1(
    amount: bigint,
    recipient: AztecAddress,
    mint = false,
    wait = false,
    interval = 5000,
  ) {
    // Create portal manager for L1 interactions
    const portal = await L1FeeJuicePortalManager.new(this.pxe, this.l1Client, this.logger)

    // Bridge tokens from L1 to L2
    const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
      await portal.bridgeTokensPublic(recipient, amount, mint)

    console.log(
      mint
        ? `Minted ${claimAmount} fee juice on L1 and pushed to L2 portal`
        : `Bridged ${claimAmount} fee juice to L2 portal`,
    )

    console.log(
      `claimAmount=${claimAmount}, claimSecret=${claimSecret}, messageHash=${messageHash}, messageLeafIndex=${messageLeafIndex}`,
    )

    console.log(`Note: You need to wait for two L2 blocks before pulling them from the L2 side`)

    if (wait) {
      console.log(`Polling every ${interval / 1000}s for L1->L2 message inclusion...`)
      await this.waitForMessageInclusion(messageHash, claimSecret, interval)
    }

    return { claimAmount, claimSecret, messageLeafIndex }
  }

  private async waitForMessageInclusion(messageHash: string, claimSecret: Fr, interval: number) {
    let witness
    while (!witness) {
      // Wait for the specified interval
      await new Promise((resolve) => setTimeout(resolve, interval))

      try {
        witness = await this.pxe.getL1ToL2MembershipWitness(
          this.feeJuiceAddress,
          Fr.fromHexString(messageHash),
          claimSecret,
        )
      } catch (err) {
        console.log(`Error getting witness: ${err}`)
      }

      if (!witness) {
        console.log(`No L1->L2 message found, checking again in ${interval / 1000}s...`)
      }
    }

    console.log(`Message included on L2. You can now consume it on L2.`)
  }

  async bridgeFeeJuiceToContract(amount: bigint, contractAddress: AztecAddress) {
    this.logger.info(`Bridging ${amount} fee juice to contract ${contractAddress}...`)

    try {
      const { claimAmount, claimSecret, messageLeafIndex } = await this.bridgeFeeJuiceOnL1(
        amount,
        contractAddress,
        true,
        true,
        5000,
      )

      this.logger.info("Bridge complete, forcing block creation...")
      await this.feeJuiceContract.methods
        .check_balance(0n)
        .send({ from: this.aliceWallet.getAddress() })
        .wait()
      await this.feeJuiceContract.methods
        .check_balance(0n)
        .send({ from: this.aliceWallet.getAddress() })
        .wait()

      this.logger.info("Claiming tokens...")
      await this.feeJuiceContract.methods
        .claim(contractAddress, claimAmount, claimSecret, messageLeafIndex)
        .send({ from: this.aliceWallet.getAddress() })
        .wait()

      const balance = await this.feeJuiceContract.methods
        .balance_of_public(contractAddress)
        .simulate({ from: this.aliceWallet.getAddress() })

      this.logger.info(`Bridging complete. Contract balance: ${balance}`)
      return balance
    } catch (error) {
      this.logger.error("Error bridging fee juice:", error)
      throw error
    }
  }

  async getFeeJuiceBalance(address: AztecAddress) {
    const balance = await this.feeJuiceContract.methods
      .balance_of_public(address)
      .simulate({ from: this.aliceWallet.getAddress() })
    return balance
  }
}

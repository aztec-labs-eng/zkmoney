//When testing locally, this will auto deploy.
//when testing on testnet/ our hosted pxe, this will be already deployed.
//all deployed on one pxe instance for now.

import {
  AccountWalletWithSecretKey,
  AztecAddress,
  Fr,
  PXE,
  L1FeeJuicePortalManager,
  createLogger,
  Logger,
  Fq,
  FeeJuicePaymentMethodWithClaim,
  AccountWallet,
  FeeJuicePaymentMethod,
  AztecNode,
} from "@aztec/aztec.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { AccountManager } from "@aztec/aztec.js"
import { mnemonicToAccount } from "viem/accounts"
import {
  createExtendedL1Client,
  createEthereumChain,
  ExtendedViemWalletClient,
} from "@aztec/ethereum"
import { ObsidionDeployerFPCContractClass } from "../services/ObsidionDeployerFPCContractClass.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { FEE_MULTIPLIER, L1_CHAIN_ID, TESTNET_TIMEOUT } from "../utils/index.js"
import { getSponsoredFeePaymentMethod } from "./sponsored_feepayment_method.js"
import { getSponsoredFPCAddress } from "./sponsored_fpc.js"
//everything is done on one pxe for now.

const MONEYMONEY = 1000000000000000000000n
const MONEYMONEY_SANDBOX = 1000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const logger = createLogger("FeeJuice")

export const OBSIDION_DEPLOYER_SECRET_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000000"

//When testing locally, this will auto deploy.
//when testing on testnet/ our hosted pxe, this will be already deployed.
//all deployed on one pxe instance for now.

export class FeeJuiceDeployer {
  private pxe: PXE
  private aztecNode: AztecNode
  private logger: Logger
  private accountManager: AccountManager | undefined
  private obsidionDeployerFPC: AccountWalletWithSecretKey | null = null
  private feeJuiceContract: FeeJuiceContract | null = null
  private l1RpcUrl: string
  private chainId: number
  private isTestnet: boolean
  private l1Clients: ExtendedViemWalletClient | undefined
  private deployer: AccountWallet | undefined
  private feeJuiceAmount: bigint

  constructor(
    pxe: PXE,
    aztecNode: AztecNode,
    l1RpcUrl: string,
    isTestnet: boolean,
    options: {
      l1Clients?: ExtendedViemWalletClient
      deployer?: AccountWallet
    },
  ) {
    this.pxe = pxe
    this.aztecNode = aztecNode
    this.logger = createLogger("FeeJuice")
    this.l1RpcUrl = l1RpcUrl
    this.chainId = isTestnet ? L1_CHAIN_ID.SEPOLIA : L1_CHAIN_ID.LOCAL
    this.isTestnet = isTestnet
    this.l1Clients = options.l1Clients
    this.deployer = options.deployer
    this.feeJuiceAmount = isTestnet ? MONEYMONEY : MONEYMONEY_SANDBOX

    console.log(
      "constructor: ",
      this.l1RpcUrl,
      this.chainId,
      this.isTestnet,
      this.deployer?.getAddress().toString(),
    )
  }

  async setup() {
    console.log("setup...")
    // Create obsidion account
    const { wallet, signingKey } = await this.createObsidionDeployerFPC()
    this.obsidionDeployerFPC = wallet

    console.log("funding obsidion account...")
    const { feeJuiceAddress, feeJuicePortalAddress, obsidionFeeJuiceContract } =
      await this.fundObsdionAccount()

    this.feeJuiceContract = obsidionFeeJuiceContract

    return {
      obsidionDeployerFPC: this.obsidionDeployerFPC,
      obsidionDeployerFPCSigningKey: signingKey,
      feeJuiceAddress,
      feeJuicePortalAddress,
      feeJuiceContract: this.feeJuiceContract,
    }
  }

  public async createObsidionDeployerFPC() {
    console.log("creating obsidion account...")
    const secretKey = Fr.fromHexString(OBSIDION_DEPLOYER_SECRET_KEY)
    const signinigKey = Fq.random()

    const accountContract = await ObsidionDeployerFPCContractClass.create(
      signinigKey,
      this.aztecNode,
    )

    console.log("accountContract:", accountContract)
    console.log("secretKey:", secretKey.toString())
    this.accountManager = await AccountManager.create(this.pxe, secretKey, accountContract)
    console.log("accountManager:", this.accountManager)

    this.logger.info("Obsidion account created:", {
      address: this.accountManager.getAddress().toString(),
    })

    // register the contract. not sure if this is needed given deploy() below might do the same.
    await this.accountManager.register()
    console.log("registered")

    if (!this.isTestnet || this.deployer) {
      this.logger.info("sandbox: deploying obsidion deployer fpc...")
      console.log("deploying obsidion deployer fpc...")
      // deploy the contract
      await this.accountManager
        .deploy({
          fee: {
            paymentMethod: this.deployer
              ? new FeeJuicePaymentMethod(this.deployer.getAddress())
              : await getSponsoredFeePaymentMethod(this.pxe),
            gasSettings: GasSettings.default({
              maxFeesPerGas: (await this.pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
            }),
          },
          skipClassRegistration: false,
          skipPublicDeployment: false,
          deployWallet: this.deployer,
        })
        .wait({
          timeout: this.isTestnet ? TESTNET_TIMEOUT : undefined,
        })
    }

    return {
      wallet: await this.accountManager.getWallet(),
      signingKey: signinigKey.toString(),
    }
  }

  async getFeeJuiceBalance(address: AztecAddress) {
    if (!this.feeJuiceContract) {
      throw new Error("FeeJuice contract not initialized")
    }
    const balance = await this.feeJuiceContract.methods.balance_of_public(address).simulate()

    //TODO: test, version using simualte public
    //this is an initializer function and not user facing
    //not using a obsidionaccount so dont think i can simualte public here

    // const args = [address.toField()]
    // const functionSignature = "balance_of_public((Field))"
    // const balanceFr = await simulatePublicCall()

    return balance
  }

  private async waitForMessageInclusion(
    feeJuiceAddress: AztecAddress,
    messageHash: string,
    claimSecret: Fr,
    interval = 5000,
  ) {
    let witness
    while (!witness) {
      await new Promise((resolve) => setTimeout(resolve, interval))
      try {
        witness = await this.pxe.getL1ToL2MembershipWitness(
          feeJuiceAddress,
          Fr.fromHexString(messageHash),
          claimSecret,
        )
      } catch (err) {
        this.logger.info(`Error getting witness: ${err}`)
      }
      if (!witness) {
        this.logger.info(`No L1->L2 message found, checking again in ${interval / 1000}s...`)
      }
    }
    this.logger.info("Message included on L2")
  }

  private async waitForStateRootChange() {
    if (this.isTestnet) {
      // if devnet, wait 2 block, i.e. 80 seconds
      // if devnet, wait until block number increases by 2
      const initialBlock = await this.pxe.getBlockNumber()
      this.logger.info(`Initial block: ${initialBlock}`)
      const targetBlock = initialBlock + 2
      let currentBlock = initialBlock

      while (currentBlock < targetBlock) {
        await new Promise((resolve) => setTimeout(resolve, 10000))
        currentBlock = await this.pxe.getBlockNumber()
        this.logger.info(`Waiting for blocks: current=${currentBlock}, target=${targetBlock}`)
      }
    } else {
      if (!this.obsidionDeployerFPC) {
        throw new Error("Obsidion account not initialized")
      }
      // await sendEmptyTxs(this.obsidionDeployerFPC, this.pxe, 2)

      const { protocolContractAddresses } = await this.pxe.getNodeInfo()
      const feeJuiceContract = await FeeJuiceContract.at(
        protocolContractAddresses.feeJuice,
        this.obsidionDeployerFPC,
      )

      const paymentMethod = await getSponsoredFeePaymentMethod(this.pxe)
      await feeJuiceContract.methods.check_balance(0n).send({ fee: { paymentMethod } }).wait()
      await feeJuiceContract.methods.check_balance(0n).send({ fee: { paymentMethod } }).wait()
    }
  }

  private async fundObsdionAccount() {
    console.log("fundObsdionAccount...")
    if (!this.obsidionDeployerFPC) {
      throw new Error("Obsidion account not initialized")
    }

    // Get contract addresses
    console.log("Getting contract addresses...")
    const { protocolContractAddresses, l1ContractAddresses } = await this.pxe.getNodeInfo()

    const feeJuiceAddress = protocolContractAddresses.feeJuice
    const feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress
    console.log("Contract addresses retrieved:", {
      feeJuiceAddress: feeJuiceAddress.toString(),
      feeJuicePortalAddress: feeJuicePortalAddress.toString(),
    })

    // Setup L1 client
    console.log("Setting up L1 clients...")
    const l1Clients = await this.setupL1Clients()
    console.log("L1 clients setup complete")

    const portalManager = await L1FeeJuicePortalManager.new(this.pxe, l1Clients, this.logger)

    const fpcAddress = this.obsidionDeployerFPC.getAddress()
    console.log("FPC Address:", fpcAddress.toString())

    // Bridge tokens from L1 to L2
    console.log("Starting bridgeTokensPublic call...")
    const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
      await portalManager.bridgeTokensPublic(fpcAddress, this.feeJuiceAmount, true)
    console.log("bridgeTokensPublic completed")

    this.logger.info("Waiting for L1->L2 message inclusion...")
    console.log("Waiting for L1->L2 message inclusion...")
    await this.waitForMessageInclusion(feeJuiceAddress, messageHash, claimSecret)
    this.logger.info("Message inclusion confirmed")
    console.log("Message inclusion confirmed")

    this.logger.info("waiting for state root change...")
    console.log("waiting for state root change...")
    await this.waitForStateRootChange()
    console.log("state root change completed")

    this.logger.info("deploying account along with claim...")

    let tx
    if (this.isTestnet && !this.deployer) {
      console.log("deploying account along with claim...")
      if (!this.accountManager) {
        throw new Error("Account manager not initialized")
      }

      tx = await this.accountManager
        .deploy({
          fee: {
            paymentMethod: new FeeJuicePaymentMethodWithClaim(this.obsidionDeployerFPC, {
              claimAmount,
              claimSecret,
              messageLeafIndex,
            }),
            gasSettings: GasSettings.default({
              maxFeesPerGas: (
                await this.obsidionDeployerFPC.getCurrentBaseFees()
              ).mul(FEE_MULTIPLIER),
            }),
          },
          skipClassRegistration: false,
          skipPublicDeployment: false,
        })
        .wait({
          timeout: this.isTestnet ? TESTNET_TIMEOUT : undefined,
        })

      this.feeJuiceContract = await FeeJuiceContract.at(feeJuiceAddress, this.obsidionDeployerFPC)
    } else {
      // Initialize the contract instance with obsidion account - this will be our single source of truth
      this.feeJuiceContract = await FeeJuiceContract.at(
        feeJuiceAddress,
        this.deployer ?? this.obsidionDeployerFPC,
      )

      console.log("claiming...")
      tx = await this.feeJuiceContract.methods
        .claim(this.obsidionDeployerFPC.getAddress(), claimAmount, claimSecret, messageLeafIndex)
        .send({
          fee: {
            paymentMethod: this.deployer
              ? new FeeJuicePaymentMethod(this.deployer.getAddress())
              : await getSponsoredFeePaymentMethod(this.pxe),
            gasSettings: GasSettings.default({
              maxFeesPerGas: (
                await this.obsidionDeployerFPC.getCurrentBaseFees()
              ).mul(FEE_MULTIPLIER),
            }),
          },
        })
        .wait({
          timeout: this.isTestnet ? TESTNET_TIMEOUT : undefined,
        })
    }

    this.logger.info("tx: ", [tx.status, tx.txHash.toString()])

    const balance = await this.feeJuiceContract.methods
      .balance_of_public(this.obsidionDeployerFPC.getAddress())
      .simulate()

    this.logger.info(`Obsidion Deployer FPC funded with ${balance.toString()} fee juice`)

    return {
      feeJuiceAddress,
      feeJuicePortalAddress,
      obsidionFeeJuiceContract: this.feeJuiceContract, // Return the stored instance
    }
  }

  private async setupL1Clients(): Promise<ExtendedViemWalletClient> {
    if (this.l1Clients) {
      return this.l1Clients
    }

    const hdAccount1 = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    const hdAccount2 = mnemonicToAccount(MNEMONIC, { addressIndex: 1 })

    const l1Clients1 = createExtendedL1Client(
      [this.l1RpcUrl],
      hdAccount1,
      createEthereumChain([this.l1RpcUrl], this.chainId).chainInfo,
    )

    // if sandbox, just return client with index 0 acc
    if (this.chainId === L1_CHAIN_ID.LOCAL) return l1Clients1

    // if devnet, return client with index 1 acc funded by index 0 acc
    const l1Clients2 = createExtendedL1Client(
      [this.l1RpcUrl],
      hdAccount2,
      createEthereumChain([this.l1RpcUrl], this.chainId).chainInfo,
    )

    const balanceInWei = await l1Clients2.getBalance({
      address: l1Clients2.account.address,
    })

    const balanceInEth = Number(balanceInWei) / 1e18
    console.log("balanceInEth: ", balanceInEth)

    if (balanceInEth < 1) {
      const txHash = await l1Clients1.sendTransaction({
        to: l1Clients2.account.address,
        value: BigInt(1e18),
      })
      console.log("txHash: ", txHash)
      // wait 10 seconds
      await new Promise((resolve) => setTimeout(resolve, 5000))

      const balanceInWei = await l1Clients2.getBalance({
        address: l1Clients2.account.address,
      })

      const balanceInEth = Number(balanceInWei) / 1e18
      console.log("ETG balance after faucet: ", balanceInEth)
    }
    console.log("address: ", l1Clients2.account.address.toString())

    return l1Clients2 as ExtendedViemWalletClient
  }
}

export async function createFeeJuiceDeployer(
  pxe: PXE,
  aztecNode: AztecNode,
  l1RpcUrl: string,
  isTestnet: boolean,
  options: {
    l1Clients?: ExtendedViemWalletClient
    deployer?: AccountWallet
  },
) {
  if (!isTestnet) {
    try {
      const sponsoredFPCAddress = await getSponsoredFPCAddress()

      const sponsoredFPCContract = await aztecNode.getContract(sponsoredFPCAddress)
      console.log("sponsoredFPCContract", sponsoredFPCContract)

      if (!sponsoredFPCContract) {
        console.log("Sponsored FPC contract not found, skipping...")
        return
      }

      await pxe.registerContract({
        instance: sponsoredFPCContract,
        artifact: (
          await import("@aztec/noir-contracts.js/SponsoredFPC")
        ).SponsoredFPCContractArtifact,
      })
    } catch (error) {
      console.error("Error registering sponsored FPC contract:", error)
      return undefined
    }
  }
  return new FeeJuiceDeployer(pxe, aztecNode, l1RpcUrl, isTestnet, options)
}

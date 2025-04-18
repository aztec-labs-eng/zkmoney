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
} from "@aztec/aztec.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { AccountManager } from "@aztec/aztec.js"
import { mnemonicToAccount } from "viem/accounts"
import { createL1Clients, createEthereumChain, L1Clients } from "./utils.js"
import { ObsidionDeployerFPCContractClass } from "./ObsidionDeployerFPCContract.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { sendEmptyTxs } from "../kernel/utils/index.js"
import { getSponsoredFeePaymentMethod } from "./sponsored_feepament_method.js"
//everything is done on one pxe for now.

const MONEYMONEY = 1000000000000000000n
const MNEMONIC = "test test test test test test test test test test test junk"
const logger = createLogger("FeeJuice")

// export const OBSIDION_DEPLOYER_SECRET_KEY =
//   "0x11b81fdfba64c70a6bd01c54c7939b7335d511eb4d848f48b1e0c7048849b8f0"
export const OBSIDION_DEPLOYER_SECRET_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000000"

//When testing locally, this will auto deploy.
//when testing on testnet/ our hosted pxe, this will be already deployed.
//all deployed on one pxe instance for now.

export class FeeJuiceDeployer {
  private pxe: PXE
  private logger: Logger
  private accountManager: AccountManager | undefined
  private obsidionDeployerFPC: AccountWalletWithSecretKey | null = null
  private feeJuiceContract: FeeJuiceContract | null = null
  private l1RpcUrl: string
  private chainId: number
  private isDevnet: boolean

  constructor(pxe: PXE, l1RpcUrl: string, isDevnet: boolean) {
    this.pxe = pxe
    this.logger = createLogger("FeeJuice")
    this.l1RpcUrl = l1RpcUrl
    this.chainId = isDevnet ? 1337 : 31337
    this.isDevnet = isDevnet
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

    const accountContract = new ObsidionDeployerFPCContractClass(signinigKey)
    this.accountManager = await AccountManager.create(this.pxe, secretKey, accountContract)

    this.logger.info("Obsidion account created:", {
      address: this.accountManager.getAddress().toString(),
    })

    // register the contract. not sure if this is needed given deploy() below might do the same.
    await this.accountManager.register()

    if (!this.isDevnet) {
      this.logger.info("sandbox: deploying obsidion deployer fpc...")
      // deploy the contract
      await this.accountManager
        .deploy({
          fee: {
            paymentMethod: await getSponsoredFeePaymentMethod(this.pxe),
          },
          skipClassRegistration: false,
          skipPublicDeployment: false,
          skipInitialization: false,
        })
        .wait()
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
    if (this.isDevnet) {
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
      await sendEmptyTxs(this.obsidionDeployerFPC, this.pxe, 2)
    }
  }

  private async fundObsdionAccount() {
    console.log("fundObsdionAccount...")
    if (!this.obsidionDeployerFPC) {
      throw new Error("Obsidion account not initialized")
    }

    // Get contract addresses
    const { protocolContractAddresses, l1ContractAddresses } = await this.pxe.getNodeInfo()

    const feeJuiceAddress = protocolContractAddresses.feeJuice
    const feeJuicePortalAddress = l1ContractAddresses.feeJuicePortalAddress

    // Setup L1 client
    const l1Clients = await this.setupL1Clients()

    const portalManager = await L1FeeJuicePortalManager.new(
      this.pxe,
      // @ts-ignore
      l1Clients.publicClient,
      l1Clients.walletClient,
      this.logger,
    )

    const fpcAddress = this.obsidionDeployerFPC.getAddress()
    console.log("fpcAddress: ", fpcAddress.toString())

    console.log("bridging tokens...")
    // Bridge tokens from L1 to L2
    const { claimAmount, claimSecret, messageHash, messageLeafIndex } =
      await portalManager.bridgeTokensPublic(fpcAddress, MONEYMONEY, true)

    this.logger.info("Waiting for L1->L2 message inclusion...")
    await this.waitForMessageInclusion(feeJuiceAddress, messageHash, claimSecret)
    this.logger.info("Message inclusion confirmed")

    this.logger.info("waiting for state root change...")
    await this.waitForStateRootChange()

    this.logger.info("deploying account along with claim...")

    let tx
    if (this.isDevnet) {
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
              maxFeesPerGas: await this.obsidionDeployerFPC.getCurrentBaseFees(),
            }),
          },
          skipClassRegistration: false,
          skipPublicDeployment: false,
          skipInitialization: false,
        })
        .wait()

      this.feeJuiceContract = await FeeJuiceContract.at(feeJuiceAddress, this.obsidionDeployerFPC)
    } else {
      // Initialize the contract instance with obsidion account - this will be our single source of truth
      this.feeJuiceContract = await FeeJuiceContract.at(feeJuiceAddress, this.obsidionDeployerFPC)

      tx = await this.feeJuiceContract.methods
        .claim(this.obsidionDeployerFPC.getAddress(), claimAmount, claimSecret, messageLeafIndex)
        .send({
          fee: {
            paymentMethod: await getSponsoredFeePaymentMethod(this.pxe),
            gasSettings: GasSettings.default({
              maxFeesPerGas: await this.obsidionDeployerFPC.getCurrentBaseFees(),
            }),
          },
        })
        .wait()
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

  private async setupL1Clients(): Promise<L1Clients> {
    const hdAccount1 = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    const hdAccount2 = mnemonicToAccount(MNEMONIC, { addressIndex: 1 })

    const l1Clients1 = createL1Clients(
      [this.l1RpcUrl],
      hdAccount1,
      createEthereumChain([this.l1RpcUrl], this.chainId).chainInfo,
    )

    // if sandbox, just return client with index 0 acc
    if (this.chainId === 31337) return l1Clients1

    // if devnet, return client with index 1 acc funded by index 0 acc
    const l1Clients2 = createL1Clients(
      [this.l1RpcUrl],
      hdAccount2,
      createEthereumChain([this.l1RpcUrl], this.chainId).chainInfo,
    )

    const balanceInWei = await l1Clients2.publicClient.getBalance({
      address: l1Clients2.walletClient.account.address,
    })

    const balanceInEth = Number(balanceInWei) / 1e18
    console.log("balanceInEth: ", balanceInEth)

    if (balanceInEth < 1) {
      const txHash = await l1Clients1.walletClient.sendTransaction({
        to: l1Clients2.walletClient.account.address,
        value: BigInt(1e18),
      })
      console.log("txHash: ", txHash)
      // wait 10 seconds
      await new Promise((resolve) => setTimeout(resolve, 5000))

      const balanceInWei = await l1Clients2.publicClient.getBalance({
        address: l1Clients2.walletClient.account.address,
      })

      const balanceInEth = Number(balanceInWei) / 1e18
      console.log("ETG balance after faucet: ", balanceInEth)
    }
    console.log("address: ", l1Clients2.walletClient.account.address.toString())

    return l1Clients2 as L1Clients
  }

  // Use this method to get the initialized contract instance
  getFeeJuiceContract() {
    if (!this.feeJuiceContract) {
      throw new Error("FeeJuice contract not initialized")
    }
    return this.feeJuiceContract
  }
}

export async function createFeeJuiceDeployer(pxe: PXE, l1RpcUrl: string, isDevnet: boolean) {
  return new FeeJuiceDeployer(pxe, l1RpcUrl, isDevnet)
}

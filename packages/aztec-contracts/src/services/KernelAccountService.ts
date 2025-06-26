import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
  AccountWallet,
  FeeJuicePaymentMethod,
  DeployMethod,
  CompleteAddress,
  SentTx,
  AztecNode,
  AuthWitness,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeeOptions } from "@aztec/entrypoints/interfaces"
import { type Salt } from "@aztec/aztec.js/account"
import { KernelAccountContractClass } from "../kernel/KernelAccountContractClass.js"
import { KernelAccountWalletWithKey } from "../kernel/KernelAccountWalletWithKey.js"
import { KernelAccount } from "../kernel/KernelAccount.js"
import { KernelAccountContract } from "../artifacts/KernelAccount.js"
import { KernelAuthenticatorInterface } from "../kernel/authenticators/index.js"
import { AUTH_TYPE, EmailParams, FEE_MULTIPLIER } from "../utils/index.js"
import { getDeployedSponsoredFPCAddress, getSponsoredFeePaymentMethod } from "../fee/index.js"
import { createAsyncTransaction } from "../utils/helper.js"

type FeeOps = {
  fpcAddress: AztecAddress
  privateFees?: boolean
}

type CreateKernelAccountWalletOptions = {
  emailParams?: EmailParams
  salt?: Salt
  feeOps?: FeeOps
  timeout?: number
  updateStatus?: (status: string) => void
}

type GetKernelAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
  emailParams?: EmailParams // TODO: not sure if this is needed anymore
}
/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param fpcAddress - Obsidian FPC address paying for the fees.
 * @param salt - Deployment salt. optional.
 */

export class KernelAccountService {
  private pxe: PXE
  private aztecNode: AztecNode

  constructor(pxe: PXE, aztecNode: AztecNode) {
    this.pxe = pxe
    this.aztecNode = aztecNode
  }

  public async createKernelAccountWallet(
    secretKey: Fr,
    authWitnessProvider: KernelAuthenticatorInterface,
    deployer: AccountWallet,
    options: CreateKernelAccountWalletOptions,
  ): Promise<{
    kernelAccount: KernelAccountWalletWithKey
    txHash: Promise<string>
    txPromise: Promise<any>
  }> {
    options.updateStatus?.(`Crafting deployment transaction...`)
    const SALT = options.salt ? new Fr(options.salt) : Fr.random()

    console.log("Creating kernel account with params:", {
      secretKey: secretKey.toString(),
      authWitnessProvider: {
        type: authWitnessProvider.constructor.name,
      },
      deployer: deployer.getAddress().toString(),
      fpcAddress: options.feeOps?.fpcAddress?.toString(),
      salt: SALT?.toString(),
      emailParams: options.emailParams,
    })

    const kernelAccountContractClass = await KernelAccountContractClass.create(
      authWitnessProvider,
      options.emailParams,
    )

    const accountManager = await AccountManager.create(
      this.pxe,
      secretKey,
      kernelAccountContractClass,
      SALT,
    )

    console.log("accountManager: ", accountManager.getAddress().toString())
    await accountManager.register()

    // Instanciate KernelAccountWalletWithKey
    const kernelAccount = new KernelAccountWalletWithKey(
      this.pxe,
      new KernelAccount(
        authWitnessProvider,
        await accountManager.getCompleteAddress(),
        await this.pxe.getNodeInfo(),
      ),
      secretKey,
      this.aztecNode,
      await kernelAccountContractClass.getContractArtifact(),
      SALT,
    )

    // Make options undefined on devnet for now.
    // when FPC === deployer, we get a "Cannot overwrite non-empty fee_payer" error only on devnet.
    // skipEmptyTx === true means it's on Devnet and so in that case we don't define options
    // it's totally fine as obsidion deployer has Fee Juice, essentially paying for the deployment.

    // TODO: now that deployer is always obsidion deployer regardless of the network, we don't pass feeOps
    // once we get rid of obsidion deployer, we can uncomment this again

    try {
      const artifact = await kernelAccountContractClass.getContractArtifact()
      const deployMethod = new DeployMethod(
        accountManager.getInstance().publicKeys,
        deployer,
        artifact,
        (address) => KernelAccountContract.at(address, artifact, deployer),
      )

      const deployArgsResult = await kernelAccountContractClass.getSudoConstructorCall(
        kernelAccount.getAddress(),
        deployer,
      )

      options.updateStatus?.(`Applying fee sponsorship...`)
      let feeOptions = await this.constructFeeOptions(deployer, options.feeOps)
      console.log("feeOptions: ", feeOptions)

      const asyncTx = createAsyncTransaction(
        async () => {
          // const txRequest = await deployMethod.create({
          //   fee: feeOptions,
          //   contractAddressSalt: SALT,
          //   universalDeploy: true,
          //   skipPublicDeployment: false,
          //   skipClassRegistration: false,
          //   extraPayloads: [deployArgsResult],
          // })

          // options.updateStatus?.(`Simulating transaction...`)
          // const simulatedTx = await deployer.simulateTx(txRequest, true)

          // options.updateStatus?.(`Proving transaction...`)
          // const provenTx = await deployer.proveTx(txRequest, simulatedTx.privateExecutionResult)

          // options.updateStatus?.(`Sending transaction...`)
          // const sentTx = new SentTx(this.pxe, deployer.sendTx(provenTx.toTx()))

          // const txHash = await sentTx.getTxHash()
          console.log("proving tx...")
          const provenTx = await deployMethod.prove({
            fee: feeOptions,
            contractAddressSalt: SALT,
            universalDeploy: true,
            skipPublicDeployment: false,
            skipClassRegistration: false,
            extraPayloads: [deployArgsResult],
          })

          console.log("sending tx...")
          const sentTx = new SentTx(this.pxe, deployer.sendTx(provenTx))

          console.log("getting tx hash...")
          const txHash = await sentTx.getTxHash()

          console.log("tx hash: ", txHash.toString())

          return { sentTx, txHash: txHash.toString() }
        },
        async ({ sentTx }) => {
          const deployTx = await sentTx.wait({
            timeout: options.timeout,
          })

          console.log("deployTx: ", deployTx.txHash.toString())
          return deployTx
        },
      )

      return {
        kernelAccount,
        txHash: asyncTx.txHash,
        txPromise: asyncTx.txPromise,
      }
    } catch (error: any) {
      console.error("Deploy failed with error:", error)
      if (error.response) {
        console.error("Response details:", error.response)
      }
      throw error
    }
  }

  public async getKernelAccountWallet(
    secretKey: Fr,
    authWitnessProvider: KernelAuthenticatorInterface,
    salt: Salt,
    options: GetKernelAccountWalletOptions,
  ): Promise<KernelAccountWalletWithKey> {
    const precomputedAddress = await this.precomputeAccountAddress(this.pxe, secretKey, salt)

    const kernelAccountContractClass = await KernelAccountContractClass.create(
      authWitnessProvider,
      options.emailParams,
      precomputedAddress,
      secretKey,
    )

    const accountManager = await AccountManager.create(
      this.pxe,
      secretKey,
      kernelAccountContractClass,
      salt,
    )
    const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

    if (options.register) {
      await accountManager.register()
    }

    return new KernelAccountWalletWithKey(
      this.pxe,
      new KernelAccount(authWitnessProvider, compAddress, await this.pxe.getNodeInfo()),
      secretKey,
      this.aztecNode,
      await kernelAccountContractClass.getContractArtifact(),
      salt,
    )
  }

  /**
   * Constructs the options for the deploy transaction.
   * @param pxe - An PXE server instance.
   * @param deployer - The deployer account.
   * @param feeOps - The fee options.
   * @param skipEmptyTx - Whether to skip the empty transaction.
   */
  public async constructFeeOptions(
    deployer: AccountWallet,
    feeOps?: FeeOps,
    isDevnet?: boolean,
  ): Promise<FeeOptions | undefined> {
    if (!feeOps) {
      console.log("constructFeeOptions: No fee options provided, using default fee payment method")
      return undefined
    }

    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await this.pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
    })

    // if fpc address is the same as the deployer, use the fee juice payment method
    // e.g. obsidion deployer fpc
    if (feeOps.fpcAddress.equals(deployer.getAddress())) {
      return {
        gasSettings,
        paymentMethod: new FeeJuicePaymentMethod(feeOps.fpcAddress),
      }
      // if fpc address is the same as the deployed sponsored fpc, use the sponsored fee payment method
    } else if (
      feeOps.fpcAddress.equals(await getDeployedSponsoredFPCAddress(this.pxe)) &&
      !isDevnet
    ) {
      return {
        gasSettings,
        paymentMethod: await getSponsoredFeePaymentMethod(this.pxe),
      }
    }

    // otherwise, use the private or public fee payment method
    // as long as obsidion deployer == our fpc, we probably don't reach here
    const fpcAddress = feeOps.fpcAddress
    const paymentMethod = feeOps.privateFees
      ? new PrivateFeePaymentMethod(fpcAddress, deployer)
      : new PublicFeePaymentMethod(fpcAddress, deployer)

    return { gasSettings, paymentMethod }
  }

  /**
   * Precomputes the account address for a given secret key and salt.
   * @param pxe - An PXE server instance.
   * @param secretKey - Secret key used to derive all the keystore keys.
   * @param authWitnessProvider - Auth witness provider instance.
   * @param salt - Deployment salt.
   */
  public async precomputeAccountAddress(
    pxe: PXE,
    secretKey: Fr,
    salt: Salt,
  ): Promise<AztecAddress> {
    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      await KernelAccountContractClass.create(mockKernelAuthenticator),
      salt,
    )
    return accountManager.getAddress()
  }
}

export const mockKernelAuthenticator: KernelAuthenticatorInterface = {
  getAddress(): AztecAddress {
    return AztecAddress.ZERO
  },
  getAuthKey() {
    return Fr.random()
  },
  getAuthType() {
    return AUTH_TYPE.WEB_AUTHN
  },
  getDeploymentFunctionAndArgs() {
    return Promise.resolve({
      constructorName: "KernelAccount",
      constructorArgs: [],
    })
  },
  rotate() {
    return Promise.resolve()
  },
  uninstall() {
    return Promise.resolve()
  },
  createAuthWit(messageHash: Fr) {
    return Promise.resolve(new AuthWitness(messageHash, [Fr.ZERO]))
  },
}

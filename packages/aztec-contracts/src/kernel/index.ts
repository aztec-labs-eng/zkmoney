import {
  Fr,
  PXE,
  AztecAddress,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
  FeeJuicePaymentMethod,
  DeployMethod,
  CompleteAddress,
  SentTx,
  AztecNode,
} from "@aztec/aztec.js"
import { FeeOptions } from "@aztec/entrypoints/interfaces"
import { AccountManager, type Salt } from "@aztec/aztec.js/account"
import { KernelAccountContractClass } from "./KernelAccountContractClass.js"
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js"
import { KernelAccount } from "./KernelAccount.js"
import { KernelAccountContract, KernelAccountContractArtifact } from "../artifacts/KernelAccount.js"
import { KernelAuthenticatorInterface } from "./authenticators/index.js"
import { EmailParams, FEE_MULTIPLIER } from "../utils/index.js"
import { getDeployedSponsoredFPCAddress, getSponsoredFeePaymentMethod } from "../fee/index.js"
import { createAsyncTransaction } from "../utils/helper.js"
import { AccountWallet } from "@aztec/aztec.js/wallet"
import { GasSettings } from "@aztec/stdlib/gas"
export * from "./authenticators/index.js"
export {
  KernelAccountContractArtifact,
  KernelAccountContractClass,
  KernelAccountWalletWithKey,
  KernelAccount,
}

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
/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param fpcAddress - Obsidian FPC address paying for the fees.
 * @param salt - Deployment salt. optional.
 */
export async function createKernelAccountWallet(
  pxe: PXE,
  aztecNode: AztecNode,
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
    fpcAddress: options.feeOps?.fpcAddress?.toString(),
    salt: SALT?.toString(),
    emailParams: options.emailParams,
  })

  const kernelAccountContractClass: KernelAccountContractClass = options.emailParams
    ? new KernelAccountContractClass(authWitnessProvider, options.emailParams)
    : new KernelAccountContractClass(authWitnessProvider)

  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    kernelAccountContractClass,
    SALT,
  )

  await accountManager.register()

  console.log("accountManager: ", accountManager.getAddress().toString())

  // Instanciate KernelAccountWalletWithKey
  const kernelAccount = new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    ),
    secretKey,
    aztecNode,
    SALT,
  )

  // Make options undefined on devnet for now.
  // when FPC === deployer, we get a "Cannot overwrite non-empty fee_payer" error only on devnet.
  // skipEmptyTx === true means it's on Devnet and so in that case we don't define options
  // it's totally fine as obsidion deployer has Fee Juice, essentially paying for the deployment.

  // TODO: now that deployer is always obsidion deployer regardless of the network, we don't pass feeOps
  // once we get rid of obsidion deployer, we can uncomment this again

  try {
    const deployMethod = new DeployMethod(
      accountManager.getInstance().publicKeys,
      deployer,
      KernelAccountContractArtifact,
      KernelAccountContract.at,
    )

    const deployArgsResult = await kernelAccountContractClass.getSudoConstructorCall(
      kernelAccount.getAddress(),
      deployer,
    )

    options.updateStatus?.(`Applying fee sponsorship...`)
    let feeOptions = await constructFeeOptions(pxe, deployer, options.feeOps)
    console.log("feeOptions: ", feeOptions)

    const asyncTx = createAsyncTransaction(
      async () => {
        const txRequest = await deployMethod.create({
          fee: feeOptions,
          contractAddressSalt: SALT,
          universalDeploy: true,
          skipPublicDeployment: false,
          skipClassRegistration: false,
          skipInitialization: true,
          extraPayloads: [deployArgsResult],
        })

        options.updateStatus?.(`Simulating transaction...`)
        const simulatedTx = await deployer.simulateTx(txRequest, true)

        options.updateStatus?.(`Proving transaction...`)
        if (!simulatedTx.privateExecutionResult) {
          throw new Error("Simulation failed: missing privateExecutionResult")
        }
        
        const privateResult = simulatedTx.privateExecutionResult as any
        console.log("Before adding timings:", "timings" in privateResult, privateResult.timings)
        if (!privateResult.timings) {
          privateResult.timings = {
            sync: 0
          }
          console.log("Added timings:", privateResult.timings)
        }
        console.log("Final timings check:", privateResult.timings, typeof privateResult.timings?.sync)
        
        const provenTx = await deployer.proveTx(txRequest, simulatedTx.privateExecutionResult)

        options.updateStatus?.(`Sending transaction...`)
        const sentTx = new SentTx(pxe, deployer.sendTx(provenTx.toTx()))

        const txHash = await sentTx.getTxHash()
        return { sentTx, txHash: txHash.toString() }
      },
      async ({ sentTx }) => {

        console.time("waiting for tx to be mined")

        const deployTx = await sentTx.wait({
          timeout: options.timeout,
        })

        console.log("deployTx: ", deployTx.txHash.toString())
        console.timeEnd("waiting for tx to be mined")
        return deployTx
      }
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

type GetKernelAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
  emailParams?: EmailParams // TODO: not sure if this is needed anymore
}

export async function getKernelAccountWallet(
  pxe: PXE,
  aztecNode: AztecNode,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt: Salt,
  options: GetKernelAccountWalletOptions,
): Promise<KernelAccountWalletWithKey> {
  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    new KernelAccountContractClass(authWitnessProvider, options.emailParams),
    salt,
  )
  const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

  if (options.register) {
    await accountManager.register()
  }

  return new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(authWitnessProvider, compAddress, await pxe.getNodeInfo()),
    secretKey,
    aztecNode,
    salt,
  )
}

/**
 * Precomputes the account address for a given secret key and salt.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param salt - Deployment salt.
 */
export async function precomputeAccountAddress(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt: Salt,
): Promise<AztecAddress> {
  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    new KernelAccountContractClass(authWitnessProvider),
    salt,
  )
  return accountManager.getAddress()
}

/**
 * Constructs the options for the deploy transaction.
 * @param pxe - An PXE server instance.
 * @param deployer - The deployer account.
 * @param feeOps - The fee options.
 * @param skipEmptyTx - Whether to skip the empty transaction.
 */
export const constructFeeOptions = async (
  pxe: PXE,
  deployer: AccountWallet,
  feeOps?: FeeOps,
  isDevnet?: boolean,
): Promise<FeeOptions | undefined> => {
  if (!feeOps) {
    console.log("constructFeeOptions: No fee options provided, using default fee payment method")
    return undefined
  }

  const gasSettings = GasSettings.default({
    maxFeesPerGas: (await pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
  })

  // if fpc address is the same as the deployer, use the fee juice payment method
  // e.g. obsidion deployer fpc
  if (feeOps.fpcAddress.equals(deployer.getAddress())) {
    return {
      gasSettings,
      paymentMethod: new FeeJuicePaymentMethod(feeOps.fpcAddress),
    }
    // if fpc address is the same as the deployed sponsored fpc, use the sponsored fee payment method
  } else if (feeOps.fpcAddress.equals(await getDeployedSponsoredFPCAddress(pxe)) && !isDevnet) {
    return {
      gasSettings,
      paymentMethod: await getSponsoredFeePaymentMethod(pxe),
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

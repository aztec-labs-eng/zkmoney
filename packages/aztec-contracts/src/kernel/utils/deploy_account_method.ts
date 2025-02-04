import { Contract, DeployOptions } from "@aztec/aztec.js"
import { AuthWitnessProvider } from "@aztec/aztec.js/account"
import { DeployMethod, Wallet } from "@aztec/aztec.js"
import { type PublicKeys } from "@aztec/circuits.js"
import {
  type ContractArtifact,
  type FunctionArtifact,
  FunctionSelector,
  encodeArguments,
  getFunctionArtifactByName,
} from "@aztec/foundation/abi"
import {
  computeCombinedPayloadHash,
  EntrypointPayload,
  ExecutionRequestInit,
} from "@aztec/aztec.js/entrypoint"

/**
 * Contract interaction for deploying an account contract. Handles fee preparation and contract initialization.
 */
export class DeployAccountMethod extends DeployMethod {
  #authWitnessProvider: AuthWitnessProvider
  #feePaymentArtifact: FunctionArtifact | undefined

  constructor(
    authWitnessProvider: AuthWitnessProvider,
    publicKeys: PublicKeys,
    wallet: Wallet,
    artifact: ContractArtifact,
    args: any[] = [],
    constructorNameOrArtifact?: string | FunctionArtifact,
    feePaymentNameOrArtifact?: string | FunctionArtifact,
  ) {
    super(
      publicKeys,
      wallet,
      artifact,
      (address, wallet) => Contract.at(address, artifact, wallet),
      args,
      constructorNameOrArtifact,
    )

    this.#authWitnessProvider = authWitnessProvider
    this.#feePaymentArtifact =
      typeof feePaymentNameOrArtifact === "string"
        ? getFunctionArtifactByName(artifact, feePaymentNameOrArtifact)
        : feePaymentNameOrArtifact
  }

  protected override async getInitializeFunctionCalls(
    options: DeployOptions,
  ): Promise<Pick<ExecutionRequestInit, "calls" | "authWitnesses" | "hashedArguments">> {
    const exec = await super.getInitializeFunctionCalls(options)

    if (options.fee && this.#feePaymentArtifact) {
      const { address } = await this.getInstance()
      const emptyAppPayload = await EntrypointPayload.fromAppExecution([])
      const fee = await this.getDefaultFeeOptions(options.fee)
      const feePayload = await EntrypointPayload.fromFeeOptions(address, fee)

      exec.calls.push({
        name: this.#feePaymentArtifact.name,
        to: address,
        args: encodeArguments(this.#feePaymentArtifact, [emptyAppPayload, feePayload, false]),
        selector: await FunctionSelector.fromNameAndParameters(
          this.#feePaymentArtifact.name,
          this.#feePaymentArtifact.parameters,
        ),
        type: this.#feePaymentArtifact.functionType,
        isStatic: this.#feePaymentArtifact.isStatic,
        returnTypes: this.#feePaymentArtifact.returnTypes,
      })

      exec.authWitnesses ??= []
      exec.hashedArguments ??= []

      exec.authWitnesses.push(
        await this.#authWitnessProvider.createAuthWit(
          await computeCombinedPayloadHash(emptyAppPayload, feePayload),
        ),
      )

      exec.hashedArguments.push(...emptyAppPayload.hashedArguments)
      exec.hashedArguments.push(...feePayload.hashedArguments)
    }

    return exec
  }
}

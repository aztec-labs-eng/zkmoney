import { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/foundation/curves/bn254"
import { type FunctionAbi, FunctionSelector, FunctionType, decodeFromAbi } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"

/**
 * Holds information about how the fee for a transaction is to be paid.
 */
export class PrivateFeePaymentMethod implements FeePaymentMethod {
  private assetPromise: Promise<AztecAddress> | null = null

  constructor(
    /**
     * Address which will hold the fee payment.
     */
    private paymentContract: AztecAddress,

    /**
     * Address of the account that will pay the fee
     */
    private sender: AztecAddress,

    /**
     * A wallet to perform the simulation to get the accepted asset
     */
    private wallet: BaseWallet,
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    protected gasSettings: GasSettings,
    /**
     * If true, the max fee will be set to 1.
     * TODO(#7694): Remove this param once the lacking feature in TXE is implemented.
     */
    private setMaxFeeToOne = false,
  ) {}

  /**
   * The asset used to pay the fee.
   * @returns The asset used to pay the fee.
   */
  async getAsset(): Promise<AztecAddress> {
    if (!this.assetPromise) {
      const abi = {
        name: "get_accepted_asset",
        functionType: FunctionType.PRIVATE,
        isOnlySelf: false,
        isStatic: false,
        parameters: [],
        returnTypes: [
          {
            kind: "struct",
            path: "authwit::aztec::protocol_types::address::aztec_address::AztecAddress",
            fields: [
              {
                name: "inner",
                type: {
                  kind: "field",
                },
              },
            ],
          },
        ],
        errorTypes: {},
        isInitializer: false,
      } as FunctionAbi
      const interaction = new ContractFunctionInteraction(
        this.wallet,
        this.paymentContract,
        abi,
        [],
      )

      const executionPayload = await interaction.request()
      this.assetPromise = this.wallet
        .simulateTx(executionPayload, {
          from: this.sender,
          skipFeeEnforcement: true,
        })
        .then((simulationResult: any) => {
          const privateReturnValues = simulationResult.getPrivateReturnValues()

          if (!privateReturnValues) {
            throw new Error("getPrivateReturnValues() returned null or undefined")
          }

          if (!privateReturnValues.nested || privateReturnValues.nested.length === 0) {
            throw new Error("privateReturnValues.nested is empty or undefined")
          }
          // When called through an account entrypoint, return values are at nested[1]
          // (nested[0] is the account entrypoint itself)
          // Try nested[1] first, fallback to nested[0] if needed
          const rawReturnValues =
            privateReturnValues.nested[1]?.values || privateReturnValues.nested[0]?.values

          if (!rawReturnValues) {
            throw new Error("rawReturnValues is null or undefined at both nested[0] and nested[1]")
          }
          const decoded = decodeFromAbi(abi.returnTypes, rawReturnValues)

          return decoded
        })
        .catch((error: any) => {
          console.error("Error in getAsset simulation: ", error)
          throw error
        }) as Promise<AztecAddress>
    }
    return this.assetPromise!
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  /**
   * Creates an execution payload to pay the fee using a private function through an FPC in the desired asset
   * @param gasSettings - The gas settings.
   * @returns An execution payload that contains the required function calls and auth witnesses.
   */
  async getExecutionPayload(): Promise<ExecutionPayload> {
    // We assume 1:1 exchange rate between fee juice and token. But in reality you would need to convert feeLimit
    // (maxFee) to be in token denomination.
    const maxFee = this.setMaxFeeToOne ? Fr.ONE : this.gasSettings.getFeeLimit()
    const txNonce = Fr.random()

    const witness = await this.wallet.createAuthWit(this.sender, {
      caller: this.paymentContract,
      call: {
        name: "transfer_private_to_public",
        args: [this.sender.toField(), this.paymentContract.toField(), maxFee, txNonce],
        selector: await FunctionSelector.fromSignature(
          "transfer_private_to_public((Field),(Field),u128,Field)",
        ),
        type: FunctionType.PRIVATE,
        hideMsgSender: false,
        isStatic: false,
        to: await this.getAsset(),
        returnTypes: [],
      },
    })

    return new ExecutionPayload(
      [
        {
          name: "fee_entrypoint_private",
          to: this.paymentContract,
          selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
          type: FunctionType.PRIVATE,
          hideMsgSender: false,
          isStatic: false,
          args: [maxFee, txNonce],
          returnTypes: [],
        },
      ],
      [witness],
      [],
      [],
      this.paymentContract, // feePayer
    )
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}

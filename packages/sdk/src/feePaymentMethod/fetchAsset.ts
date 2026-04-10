import { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/foundation/curves/bn254"
import { decodeFromAbi, FunctionAbi, FunctionType } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"

export async function fetchAcceptedAsset(
  wallet: BaseWallet,
  paymentContract: AztecAddress,
  sender: AztecAddress,
): Promise<AztecAddress> {
  const abi = {
    name: "get_accepted_asset",
    functionType: FunctionType.PRIVATE,
    isOnlySelf: false,
    isStatic: false,
    parameters: [],
    returnTypes: [
      {
        kind: "struct",
        path: "aztec::protocol::address::aztec_address::AztecAddress",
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

  const interaction = new ContractFunctionInteraction(wallet, paymentContract, abi, [])

  const executionPayload = await interaction.request()
  const simulatedTx = await wallet.simulateTx(executionPayload, {
    from: sender,
    skipFeeEnforcement: true,
  })

  const privateReturnValues = simulatedTx.getPrivateReturnValues()
  const requiredLength = 1

  let rawReturnValues: Fr[] | undefined
  if ((privateReturnValues.values?.length ?? 0) >= requiredLength) {
    rawReturnValues = privateReturnValues.values
  } else {
    const nested = privateReturnValues.nested
    for (let i = 0; nested && i < nested.length; i++) {
      const values = nested[i]?.values
      if (values && values.length >= requiredLength) {
        rawReturnValues = values
        break
      }
    }
  }

  if (!rawReturnValues || rawReturnValues.length < requiredLength) {
    throw new Error(
      "Simulation returned no private return values for get_accepted_asset. " +
        "When the call is routed through an account contract, return values may be at a different nested index.",
    )
  }

  return decodeFromAbi(abi.returnTypes, rawReturnValues) as AztecAddress
}

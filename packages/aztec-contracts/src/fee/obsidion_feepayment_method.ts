// import { AztecAddress } from "@aztec/stdlib/aztec-address"
// import { Fr } from "@aztec/foundation/fields"
// import { FunctionSelector } from "@aztec/stdlib/abi"
// import { FunctionType } from "@aztec/stdlib/abi"
// import { FeePaymentMethod } from "@aztec/aztec.js/fee"
// import { FunctionCall } from "@aztec/stdlib/abi"
// import { ExecutionPayload } from "@aztec/entrypoints/payload"
// import { GasSettings } from "@aztec/stdlib/gas"

// export class ObsidionFeeJuicePaymentMethod implements FeePaymentMethod {
//   constructor(protected sender: AztecAddress, protected gasSettings: GasSettings) {}

//   getAsset() {
//     return Promise.resolve(ProtocolContractAddress.FeeJuice)
//   }

//   async getExecutionPayload(): Promise<ExecutionPayload> {
//     const maxFee = this.gasSettings.getFeeLimit()
//     const nonce = Fr.random()
//     const calls = [
//       {
//         name: "fee_entrypoint_private",
//         to: this.sender,
//         selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
//         type: FunctionType.PRIVATE,
//         isStatic: false,
//         args: [maxFee, nonce],
//         returnTypes: [],
//       },
//     ]

//     return new ExecutionPayload(calls, [], [])
//   }

//   getFeePayer(): Promise<AztecAddress> {
//     return Promise.resolve(this.sender)
//   }

//   getGasSettings(): GasSettings | undefined {
//     return this.gasSettings
//   }
// }

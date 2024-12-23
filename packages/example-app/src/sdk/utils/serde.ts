import { FunctionCall } from "@aztec/circuit-types"
import { FunctionType } from "@aztec/foundation/abi"
import { TransactionFunctionCall } from "../walletmesh/aztec-rpc/types"

// FunctionType

// export const serde = {
// 	FunctionCall: {
// 		serialize: async (fc: FunctionCall) => ({
// 			selector: fc.selector.toString(),
// 			name: fc.name,
// 			type: fc.type,
// 			isStatic: fc.isStatic,
// 			to: fc.to.toString(),
// 			args: fc.args.map((fr) => fr.toString()),
// 			returnTypes: fc.returnTypes,
// 		}),
// 		deserialize: async (fc: any) => {
// 			const { Fr, AztecAddress, FunctionSelector } = await import(
// 				"@aztec/aztec.js"
// 			);
// 			return {
// 				selector: FunctionSelector.fromString(fc.selector),
// 				name: fc.name,
// 				type: fc.type,
// 				isStatic: fc.isStatic == "true",
// 				to: AztecAddress.fromString(fc.to),
// 				args: fc.args.map((fr: string) => Fr.fromString(fr)),
// 				returnTypes: fc.returnTypes,
// 			} as FunctionCall;
// 		},
// 	},
// };

export const serde = {
  FunctionCall: {
    serialize: async (fc: FunctionCall) =>
      ({
        contractAddress: fc.to.toString(),
        functionName: fc.name,
        args: fc.args.map((fr) => fr.toString()),
      } as TransactionFunctionCall),
    deserialize: async (fc: TransactionFunctionCall) => {
      const { Fr, AztecAddress } = await import("@aztec/aztec.js")
      return {
        to: AztecAddress.fromString(fc.contractAddress),
        name: fc.functionName,
        args: fc.args.map((fr: unknown) => Fr.fromString(fr as string)),
      } as FunctionCall
    },
  },
}

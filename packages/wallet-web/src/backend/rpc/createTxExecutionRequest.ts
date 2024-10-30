import { ExecutionRequestInit } from "@aztec/aztec.js/entrypoint";
import { serde } from "../utils/serde";
import {
	AccountWallet,
	PackedValues,
	TxExecutionRequest,
} from "@aztec/aztec.js";

export async function createTxExecutionRequest(
	account: AccountWallet,
	param: any
) {
	const signedTxRequest: TxExecutionRequest =
		await account.createTxExecutionRequest({
			calls: await Promise.all(
				param.calls.map((call: any) => serde.FunctionCall.deserialize(call))
			),
		});

	console.log("signedTxRequest: ", signedTxRequest.toString());
	return signedTxRequest.toString();
}

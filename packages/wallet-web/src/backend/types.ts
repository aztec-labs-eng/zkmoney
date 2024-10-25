import { AbiType } from "@aztec/aztec.js";

export type SerializedFunctionCall = {
	selector: string;
	name: string;
	type: string;
	isStatic: boolean;
	to: string;
	args: string[];
	returnTypes: AbiType[];
};

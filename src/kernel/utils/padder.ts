import { Fr } from "@aztec/circuits.js";
import { MAX_INSTALL_KEYS_LEN, MAX_WITNESS_LEN } from "./constants.js";

type Witness = (Fr | number)[];

export function padWitness(witness: Witness): Witness {
	if (witness.length < MAX_WITNESS_LEN) {
		witness = [
			...witness,
			...new Array<Fr>(MAX_WITNESS_LEN - witness.length).fill(Fr.ZERO),
		];
	}
	return witness;
}

// export function padDeploymentArgs(args: Buffer | Fr[]): Fr[] {
// 	if (args.length < MAX_INSTALL_KEYS_LEN) {
// 		let fieldArray: Fr[] = [];
// 		if (Buffer.isBuffer(args)) {
// 			fieldArray = Array.from(args).map((arg) => new Fr(arg));
// 			console.log("len: ", fieldArray.length);
// 		} else {
// 			fieldArray = args;
// 		}
// 		fieldArray = padFrArray(fieldArray, MAX_WITNESS_LEN);
// 		console.log("len after padded: ", fieldArray.length);
// 		return fieldArray;
// 	} else {
// 		throw "len too long > MAX_INSTALL_KEYS_LEN";
// 	}
// }
export function padDeploymentArgs(args: Buffer | Fr[]): Fr[] {
	console.log("padDeploymentArgs...");
	if (!args) {
		console.error("args is undefined or null");
		return new Array(MAX_WITNESS_LEN).fill(Fr.ZERO);
	}

	let fieldArray: Fr[];
	if (Buffer.isBuffer(args) || (args as any).type === "Buffer") {
		console.log("args is buffer");
		const bufferData = Buffer.isBuffer(args)
			? args
			: Buffer.from((args as any).data);
		fieldArray = Array.from(bufferData).map((arg) => new Fr(BigInt(arg)));
	} else {
		console.log("args is not buffer");
		fieldArray = args as Fr[];
	}

	if (!Array.isArray(fieldArray) || fieldArray.length === 0) {
		console.error("fieldArray is not a valid array");
		return new Array(MAX_WITNESS_LEN).fill(Fr.ZERO);
	}

	const argsLength = fieldArray.length;
	if (argsLength > MAX_INSTALL_KEYS_LEN) {
		throw new Error(
			`Length ${argsLength} exceeds MAX_INSTALL_KEYS_LEN (${MAX_INSTALL_KEYS_LEN})`
		);
	}

	fieldArray = padFrArray(fieldArray, MAX_WITNESS_LEN);
	console.log("len after padded: ", fieldArray.length);
	return fieldArray;
}

export function padFrArray(array: Fr[], len: number) {
	return [...array, ...new Array<Fr>(len - array.length).fill(Fr.ZERO)];
}

export function padArray(array: any[], len: number, value: any) {
	return [...array, ...new Array<any>(len - array.length).fill(value)];
}

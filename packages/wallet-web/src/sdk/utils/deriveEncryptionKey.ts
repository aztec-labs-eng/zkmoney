import { Fr } from "@aztec/circuits.js";

export function deriveEncryptionKey(privateKey: string): Fr {
	let secretKey = Fr.fromString("0x" + privateKey);
	if (BigInt("0x" + privateKey) > Fr.MODULUS) {
		console.log("reducing private key...");
		secretKey = new Fr(BigInt("0x" + privateKey) % Fr.MODULUS);
		console.log("reducedPK: ", secretKey.toString());
	}
	// TODO: figure out if using the private key without reduction is fine
	// it looks pretty small tho.

	return secretKey;
}

// google
// 23a7afaccd7c5efead2621861af833d203e3e3814d0de0b126825084afafcfc2
// 23a7afaccd7c5efead2621861af833d203e3e3814d0de0b126825084afafcfc2

// discord
// 130996c76da87ce88f7e9033501fdd2c345c50143e7c7aea468b8a8db6514099

// gmail
// 08475bdf9395a46502434d22bc1749836e5ffed886e3bbdada5b0a666cd6efb0

/*

logged-out or logged-in
 - logged-out -> login
    - account exists or account doesn't exist
		- account exists -> getAccountWallet
	    - account doesn't exist -> deployAndGetKernelAccountWallet

 - logged-in -> account exists or account doesn't exist
	- account exists -> getAccountWallet
	- account doesn't exist -> deployAndGetKernelAccountWallet


*/

// 0x1717a

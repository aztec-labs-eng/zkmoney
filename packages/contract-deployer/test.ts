import { AztecAddress, createPXEClient, Fq, waitForPXE } from "@aztec/aztec.js";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import {
	getObsidionDeployerFPCWallet,
	KernelAccountContract,
} from "@obsidion/kernel";

// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./test.ts

// const PXE_URL = "http://localhost:8080";
const PXE_URL = "https://pxe.obsidion.xyz";
const client = createPXEClient(PXE_URL);

// async function getFirstBlock() {
//   console.log("Waiting for PXE...")
//   await waitForPXE(client)

//   console.log("Getting first block...")
//   const firstBlock = await client.getBlock(1)
//   if (!firstBlock) {
//     throw new Error("First block not found")
//   }

//   console.log("hash: ", (await firstBlock.hash()).toString())
// }

// getFirstBlock()

// 0x1bf729d6820c7353a18c2da120b9f2155fd319aa6e563ed03ba0bf17297e539c

async function fetchETHBalance() {
	const account = await getObsidionDeployerFPCWallet(
		client,
		AztecAddress.fromString(
			"0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0"
		),
		Fq.fromString(
			"0x178ed2a92a28e9e27df5f3cae20e9c224ab6a3fc3ceaf33668872ac5d1cef21f"
		)
	);

	const tokenContract = await TokenContract.at(
		AztecAddress.fromString(
			"0x131b4d02b60b399f6bf7fd751759d8165bdd77ecaee925e6bc97f68e3caa3225"
		),
		account
	);

	const balance = await tokenContract.methods
		.balance_of_private(account.getAddress())
		.simulate();
	console.log("balance: ", balance);

	// await tokenContract.methods
	//   .mint_to_private(account.getAddress(), account.getAddress(), BigInt(30e18))
	//   .send()
	//   .wait()

	// const balanceAfterMint = await tokenContract.methods
	//   .balance_of_private(account.getAddress())
	//   .simulate()
	// console.log("balanceAfterMint: ", balanceAfterMint)
}

fetchETHBalance();

async function getBlock() {
	console.log("Waiting for PXE...");
	await waitForPXE(client);

	console.log("Getting first block...");
	const blockNumber = await client.getBlockNumber();
	if (!blockNumber) {
		throw new Error("First block not found");
	}

	console.log("blockNumber: ", blockNumber);
}

getBlock();

// async function isAuthenticatorEnabled() {
//   console.log("Waiting for PXE...")
//   await waitForPXE(client)

//   const account = await getObsidionDeployerFPCWallet(
//     client,
//     AztecAddress.fromString("0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0"),
//     Fq.fromString("0x178ed2a92a28e9e27df5f3cae20e9c224ab6a3fc3ceaf33668872ac5d1cef21f"),
//   )

//   const kernelContract = await KernelAccountContract.at(
//     AztecAddress.fromString("0x196388555bf4164ec7939fc384133a174dbb322ea2c3079583bdcabe3dabe31e"),
//     account,
//   )

//   const isInstalled = await kernelContract.methods
//     .is_authenticator_enabled(
//       // AztecAddress.fromString("0x2908d7559ed6932a6857b3e677ce8741fb728efcac95843bcf839b94d121f4c8"),
//       // AztecAddress.fromString("0x1d7b73fa8a705caa66dc944acb424744af81ba4a6c633e172810895ee28ac366"),
//       // AztecAddress.fromString("0x0984cab474f13b505f885e4d0ec12e59a8f15aec6507198a55077af41c38ae65"),
//       AztecAddress.fromString("0x237e8c2b627cb8b7b83c946d0ae669782ed20f5c5a8b53d167bd9d8aa96a83e5"),
//     )
//     .simulate()

//   console.log("isInstalled: ", isInstalled)
// }

// isAuthenticatorEnabled()

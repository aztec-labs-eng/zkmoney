import { createPXEClient, PXE } from "@aztec/aztec.js";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import { parseUnits } from "viem";
import { writeFileSync } from "fs";
import {
	createFeeJuiceDeployer,
	WebauthnModuleContract,
} from "@obsidion/kernel";

// run: node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
// upload: rsync -av --exclude='.git' --exclude='node_modules' --exclude='*.log' -e "ssh -i ~/.ssh/aws_pixie" ./ ubuntu@18.143.122.241:/home/ubuntu/contract-deployer

type DEPLOYED_ADDRESS = Record<string, DeployedContractAddresses>;

export type DeployedContractAddresses = {
	obsidionDeployerFPC: string;
	obsidionDeployerFPCSigningKey: string;
	webauthnModule: string;
	tokens: {
		ETH: string;
		DAI: string;
		USDC: string;
	};
	fpcAddress: string;
	emailRegistry: string;
};

const faucetAssets = [
	{
		name: "Ethereum",
		symbol: "ETH",
		decimals: 18,
		amount: "300",
	},
	{
		name: "Dai Stablecoin",
		symbol: "DAI",
		decimals: 18,
		amount: "100000",
	},
	{
		name: "USD Coin",
		symbol: "USDC",
		decimals: 6,
		amount: "100000",
	},
];

// const PXE_URL = "http://localhost:8080"
const PXE_URL = "https://pxe.obsidion.xyz";
const pxe = createPXEClient(PXE_URL);

// const L1_RPC_URL = "http://localhost:8545"
// const NETWORK_NAME = "sandbox"
const L1_RPC_URL = "http://34.169.23.8:8545";
const NETWORK_NAME = "devnet";

async function deployContracts(
	pxe: PXE,
	l1RpcUrl: string,
	networkName: string
) {
	try {
		console.log("Deploying contracts...");
		const feeJuiceDeployer = await createFeeJuiceDeployer(
			pxe,
			l1RpcUrl,
			networkName == "devnet"
		);

		const { obsidionDeployerFPC, obsidionDeployerFPCSigningKey } =
			await feeJuiceDeployer.setup();

		console.log("Deployer:", obsidionDeployerFPC.getAddress().toString());
		console.log("Deployer signing key:", obsidionDeployerFPCSigningKey);

		// Deploy the contract
		console.log("Deploying WebauthnModule...");
		const webauthnModule = await WebauthnModuleContract.deploy(
			obsidionDeployerFPC
		)
			.send()
			.wait();
		const webauthnModuleAddress =
			webauthnModule.contract.address.toString() as string;
		console.log("WebauthnModule deployed at:", webauthnModuleAddress);

		console.log("Deploying tokens...");
		const tokenDeployPromises = faucetAssets.map(async (asset) => {
			console.log("Deploying token:", asset.symbol);
			const token = await TokenContract.deploy(
				obsidionDeployerFPC,
				obsidionDeployerFPC.getAddress(),
				asset.name,
				asset.symbol,
				asset.decimals
			)
				.send()
				.wait();

			const tokenContract: TokenContract = token.contract;
			const amount = parseUnits(asset.amount, asset.decimals);

			console.log(`Minting ${asset.symbol} to public...`);
			await tokenContract.methods
				.mint_to_public(obsidionDeployerFPC.getAddress(), amount)
				.send()
				.wait();

			console.log(`Minting ${asset.symbol} to private...`);
			await tokenContract.methods
				.mint_to_private(
					obsidionDeployerFPC.getAddress(),
					obsidionDeployerFPC.getAddress(),
					amount
				)
				.send()
				.wait();

			console.log(
				`${asset.symbol} Private balance:`,
				await tokenContract.methods
					.balance_of_private(obsidionDeployerFPC.getAddress())
					.simulate()
			);
			console.log(
				`${asset.symbol} Public balance:`,
				await tokenContract.methods
					.balance_of_public(obsidionDeployerFPC.getAddress())
					.simulate()
			);

			const key = asset.symbol;
			return {
				symbol: key,
				address: token.contract.address.toString() as string,
			};
		});

		const tokenResults = await Promise.all(tokenDeployPromises);

		console.log("Tokens deployed");

		const formattedTokens = tokenResults.reduce(
			(acc, token) => {
				if (token.symbol === "ETH") acc.ETH = token.address;
				else if (token.symbol === "DAI") acc.DAI = token.address;
				else if (token.symbol === "USDC") acc.USDC = token.address;
				return acc;
			},
			{ ETH: "", DAI: "", USDC: "" } as DeployedContractAddresses["tokens"]
		);

		const deployedContracts: DeployedContractAddresses = {
			obsidionDeployerFPC: obsidionDeployerFPC.getAddress().toString(),
			obsidionDeployerFPCSigningKey: obsidionDeployerFPCSigningKey,
			webauthnModule: webauthnModuleAddress,
			tokens: formattedTokens as DeployedContractAddresses["tokens"],
			fpcAddress: obsidionDeployerFPC.getAddress().toString(),
			emailRegistry: "",
		};

		const DEPLOYED_ADDRESS: DEPLOYED_ADDRESS = {
			[NETWORK_NAME]: deployedContracts,
		};

		console.log("DEPLOYED_ADDRESS:", DEPLOYED_ADDRESS);

		writeFileSync(
			"./address-registry/deployed-contracts.json",
			JSON.stringify(DEPLOYED_ADDRESS, null, 2)
		);
		console.log("Contract addresses written to deployed-contracts.json");
	} catch (error) {
		console.error("Error deploying contracts:", error);
	}
}

deployContracts(pxe, L1_RPC_URL, NETWORK_NAME);

// const writeAddressRegistry = () => {
//   const DEPLOYED_ADDRESS: DEPLOYED_ADDRESS = {
//     devnet: {
//       obsidionDeployerFPC: "0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0",
//       obsidionDeployerFPCSigningKey:
//         "0x178ed2a92a28e9e27df5f3cae20e9c224ab6a3fc3ceaf33668872ac5d1cef21f",
//       webauthnModule: "0x2908d7559ed6932a6857b3e677ce8741fb728efcac95843bcf839b94d121f4c8",
//       tokens: {
//         ETH: "0x131b4d02b60b399f6bf7fd751759d8165bdd77ecaee925e6bc97f68e3caa3225",
//         DAI: "0x1b814720ac7b5fd6a8c8dfe282cec1f992d15364ff082121d57ac714ad468d80",
//         USDC: "0x148780a4e36da98d007741a263b6fda1ae585ff6f421e13287bd6adbb8909b42",
//       },
//       fpcAddress: "0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0",
//       emailRegistry: "",
//     },
//   }

//   writeFileSync(
//     "./address-registry/deployed-contracts.json",
//     JSON.stringify(DEPLOYED_ADDRESS, null, 2),
//   )
// }

// writeAddressRegistry()

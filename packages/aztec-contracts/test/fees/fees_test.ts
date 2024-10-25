import // getSchnorrAccount,
// SchnorrAccountContractArtifact,
"@aztec/accounts/schnorr";
import {
	AccountManager,
	type AccountWallet,
	AztecAddress,
	type AztecNode,
	BatchCall,
	ContractMethod,
	type DebugLogger,
	ExtendedNote,
	Fr,
	NoFeePaymentMethod,
	Note,
	type PXE,
	SignerlessWallet,
	type TxHash,
	Wallet,
	computeSecretHash,
	createDebugLogger,
	createPXEClient,
} from "@aztec/aztec.js";
// import { getCanonicalProtocolContract } from "@aztec/protocol-contracts";
// import { DefaultMultiCallEntrypoint } from "@aztec/aztec.js/entrypoint";
// import {
// 	EthAddress,
// 	GasSettings,
// 	GrumpkinScalar,
// 	MAX_PACKED_PUBLIC_BYTECODE_SIZE_IN_FIELDS,
// 	computePartialAddress,
// 	getContractClassFromArtifact,
// } from "@aztec/circuits.js";
// import { createL1Clients } from "@aztec/ethereum";
// import { PortalERC20Abi } from "@aztec/l1-artifacts";
// import {
// 	AppSubscriptionContract,
// 	TokenContract as BananaCoin,
// 	CounterContract,
// 	FPCContract,
// 	FeeJuiceContract,
// 	FeeJuiceContractArtifact,
// 	PrivateFPCContract,
// 	SchnorrAccountContractArtifact,
// 	TokenContract,
// } from "@aztec/noir-contracts.js";
import { DefaultMultiCallEntrypoint } from "@aztec/aztec.js/entrypoint";
import {
	EthAddress,
	GasSettings,
	GrumpkinScalar,
	MAX_PACKED_PUBLIC_BYTECODE_SIZE_IN_FIELDS,
	computePartialAddress,
	getContractClassFromArtifact,
} from "@aztec/circuits.js";
import { createL1Clients } from "@aztec/ethereum";
import { TestERC20Abi } from "@aztec/l1-artifacts";
import {
	AppSubscriptionContract,
	TokenContract as BananaCoin,
	CounterContract,
	FPCContract,
	FeeJuiceContract,
	PrivateFPCContract,
	TokenContract,
} from "@aztec/noir-contracts.js";
import { getCanonicalFeeJuice } from "@aztec/protocol-contracts/fee-juice";

import { getContract } from "viem";

import { MNEMONIC } from "../fixtures/fixtures.js";
import {
	FeeJuicePortalTestingHarnessFactory,
	type GasBridgingTestHarness,
} from "../shared/gas_portal_test_harness.js";
import {
	deployInstance,
	registerContractClass,
} from "@aztec/aztec.js/deployment";
import { L1_RPC_URL, SANDBOX_URL } from "../constants.js";
import {
	deployInitialTestAccounts,
	getDeployedTestAccountsWallets,
	INITIAL_TEST_SECRET_KEYS,
} from "@aztec/accounts/testing";
import { bufferAsFields } from "@aztec/foundation/abi";
import { SchnorrAccountContractArtifact } from "../artifacts/SchnorrAccount.js";
import { getSchnorrAccount } from "../artifacts/index.js";
// import {
// 	type ISnapshotManager,
// 	addAccounts,
// 	createSnapshotManager,
// } from "../fixtures/snapshot_manager.js";
// import {
// 	type BalancesFn,
// 	deployCanonicalFeeJuice,
// 	ensureAccountsPubliclyDeployed,
// 	getBalancesFn,
// } from "../fixtures/utils.js";
// const { E2E_DATA_PATH: dataPath } = process.env;

/**
 * Test fixture for testing fees. Provides the following snapshots:
 * InitialAccounts: Initializes 3 Schnorr account contracts.
 * PublicDeployAccounts: Deploys the accounts publicly.
 * DeployFeeJuice: Deploys the Fee Juice contract.
 * FPCSetup: Deploys BananaCoin and FPC contracts, and bridges gas from L1.
 * FundAlice: Mints private and public bananas to Alice.
 * SetupSubscription: Deploys a counter contract and a subscription contract, and mints Fee Juice to the subscription contract.
 */
export class FeesTest {
	// private snapshotManager: ISnapshotManager;
	private wallets: AccountWallet[] = [];

	public logger: DebugLogger;
	public pxe!: PXE;
	// public aztecNode!: AztecNode;

	public aliceWallet!: AccountWallet;
	public aliceAddress!: AztecAddress;
	public bobWallet!: AccountWallet;
	public bobAddress!: AztecAddress;
	public sequencerAddress!: AztecAddress;
	public coinbase!: EthAddress;

	public gasSettings = GasSettings.default();
	public maxFee = this.gasSettings.getFeeLimit().toBigInt();

	public feeJuiceContract!: FeeJuiceContract;
	public bananaCoin!: BananaCoin;
	public bananaFPC!: FPCContract;
	public token!: TokenContract;
	public privateFPC!: PrivateFPCContract;
	public counterContract!: CounterContract;
	public subscriptionContract!: AppSubscriptionContract;
	public feeJuiceBridgeTestHarness!: GasBridgingTestHarness;

	public getCoinbaseBalance!: () => Promise<bigint>;
	public getGasBalanceFn!: BalancesFn;
	public getBananaPublicBalanceFn!: BalancesFn;
	public getBananaPrivateBalanceFn!: BalancesFn;
	public getTokenBalanceFn!: BalancesFn;

	public readonly INITIAL_GAS_BALANCE = BigInt(1e15);
	public readonly ALICE_INITIAL_BANANAS = BigInt(1e12);
	public readonly SUBSCRIPTION_AMOUNT = 10_000n;
	public readonly APP_SPONSORED_TX_GAS_LIMIT = BigInt(10e9);

	constructor(testName: string) {
		this.logger = createDebugLogger(`aztec:e2e_fees:${testName}`);
		// this.snapshotManager = createSnapshotManager(
		// 	`e2e_fees/${testName}`,
		// 	dataPath
		// );
	}

	// async setup() {
	// 	const context = await this.snapshotManager.setup();
	// 	await context.aztecNode.setConfig({
	// 		feeRecipient: this.sequencerAddress,
	// 		coinbase: this.coinbase,
	// 	});
	// 	return this;
	// }
	async setup() {
		return this;
	}

	// async teardown() {
	// 	await this.snapshotManager.teardown();
	// }

	// async catchUpProvenChain() {
	// 	const bn = await this.aztecNode.getBlockNumber();
	// 	while ((await this.aztecNode.getProvenBlockNumber()) < bn) {
	// 		await sleep(1000);
	// 	}
	// }

	/** Alice mints Token  */
	async mintToken(amount: bigint) {
		const balanceBefore = await this.token.methods
			.balance_of_private(this.aliceAddress)
			.simulate();
		await this.token.methods.privately_mint_private_note(amount).send().wait();
		const balanceAfter = await this.token.methods
			.balance_of_private(this.aliceAddress)
			.simulate();
		expect(balanceAfter).toEqual(balanceBefore + amount);
	}

	async mintAndBridgeFeeJuice(address: AztecAddress, amount: bigint) {
		const { secret } = await this.feeJuiceBridgeTestHarness.prepareTokensOnL1(
			amount,
			amount,
			address
		);

		await this.feeJuiceContract.methods
			.claim(address, amount, secret)
			.send()
			.wait();
	}

	/** Alice mints bananaCoin tokens privately to the target address and redeems them. */
	async mintPrivateBananas(amount: bigint, address: AztecAddress) {
		const balanceBefore = await this.bananaCoin.methods
			.balance_of_private(address)
			.simulate();
		const secret = await this.mintShieldedBananas(amount, address);
		await this.redeemShieldedBananas(amount, address, secret);
		const balanceAfter = await this.bananaCoin.methods
			.balance_of_private(address)
			.simulate();
		expect(balanceAfter).toEqual(balanceBefore + amount);
	}

	/** Alice mints bananaCoin tokens privately to the target address but does not redeem them yet. */
	async mintShieldedBananas(amount: bigint, address: AztecAddress) {
		const secret = Fr.random();
		const secretHash = computeSecretHash(secret);
		this.logger.debug(
			`Minting ${amount} bananas privately for ${address} with secret ${secretHash.toString()}`
		);
		const receipt = await this.bananaCoin.methods
			.mint_private(amount, secretHash)
			.send()
			.wait();
		await this.addPendingShieldNoteToPXE(
			this.aliceAddress,
			amount,
			secretHash,
			receipt.txHash
		);
		return secret;
	}

	/** Redeemer (defaults to Alice) redeems shielded bananas for the target address. */
	async redeemShieldedBananas(
		amount: bigint,
		address: AztecAddress,
		secret: Fr,
		redeemer?: AccountWallet
	) {
		this.logger.debug(`Redeeming ${amount} bananas for ${address}`);
		const bananaCoin = redeemer
			? this.bananaCoin.withWallet(redeemer)
			: this.bananaCoin;
		await bananaCoin.methods
			.redeem_shield(address, amount, secret)
			.send()
			.wait();
	}

	/** Adds a pending shield transparent node for the banana coin token contract to the pxe. */
	async addPendingShieldNoteToPXE(
		owner: AztecAddress | AccountWallet,
		amount: bigint,
		secretHash: Fr,
		txHash: TxHash
	) {
		const note = new Note([new Fr(amount), secretHash]);
		const ownerAddress = "getAddress" in owner ? owner.getAddress() : owner;
		const extendedNote = new ExtendedNote(
			note,
			ownerAddress,
			this.bananaCoin.address,
			BananaCoin.storage.pending_shields.slot,
			BananaCoin.notes.TransparentNote.id,
			txHash
		);
		await this.pxe.addNote(extendedNote, ownerAddress);
	}

	public async applyBaseSnapshots() {
		console.log("applying base snapshots");
		await this.applyInitialAccountsSnapshot();
		console.log("applying public deploy accounts snapshot");
		await this.applyPublicDeployAccountsSnapshot();
		console.log("applying deploy fee juice snapshot");
		await this.applyDeployFeeJuiceSnapshot();
		console.log("applying deploy banana token snapshot");
		await this.applyDeployBananaTokenSnapshot();
	}

	// async applyInitialAccountsSnapshot() {
	// 	await this.snapshotManager.snapshot(
	// 		"initial_accounts",
	// 		addAccounts(3, this.logger),
	// 		async ({ accountKeys }, { pxe, aztecNode, aztecNodeConfig }) => {
	// 			this.pxe = pxe;
	// 			this.aztecNode = aztecNode;
	// 			const accountManagers = accountKeys.map((ak) =>
	// 				getSchnorrAccount(pxe, ak[0], ak[1], 1)
	// 			);
	// 			await Promise.all(accountManagers.map((a) => a.register()));
	// 			this.wallets = await Promise.all(
	// 				accountManagers.map((a) => a.getWallet())
	// 			);
	// 			this.wallets.forEach((w, i) =>
	// 				this.logger.verbose(`Wallet ${i} address: ${w.getAddress()}`)
	// 			);
	// 			[this.aliceWallet, this.bobWallet] = this.wallets.slice(0, 2);
	// 			[this.aliceAddress, this.bobAddress, this.sequencerAddress] =
	// 				this.wallets.map((w) => w.getAddress());
	// 			this.feeJuiceContract = await FeeJuiceContract.at(
	// 				getCanonicalFeeJuice().address,
	// 				this.aliceWallet
	// 			);
	// 			const bobInstance = await this.bobWallet.getContractInstance(
	// 				this.bobAddress
	// 			);
	// 			if (!bobInstance) {
	// 				throw new Error("Bob instance not found");
	// 			}
	// 			await this.aliceWallet.registerAccount(
	// 				accountKeys[1][0],
	// 				computePartialAddress(bobInstance)
	// 			);
	// 			this.coinbase = EthAddress.random();

	// 			const { publicClient, walletClient } = createL1Clients(
	// 				aztecNodeConfig.l1RpcUrl,
	// 				MNEMONIC
	// 			);
	// 			this.feeJuiceBridgeTestHarness =
	// 				await FeeJuicePortalTestingHarnessFactory.create({
	// 					aztecNode: aztecNode,
	// 					pxeService: pxe,
	// 					publicClient: publicClient,
	// 					walletClient: walletClient,
	// 					wallet: this.aliceWallet,
	// 					logger: this.logger,
	// 				});
	// 		}
	// 	);
	// }

	async applyInitialAccountsSnapshot() {
		//
		// async ({ accountKeys, pxe, aztecNode, aztecNodeConfig }: any) => {

		this.pxe = createPXEClient(SANDBOX_URL);
		// const accounts = await getDeployedTestAccountsWallets(this.pxe);
		// await deployInitialTestAccounts(this.pxe);

		const { accountKeys } = await addAccounts(
			3,
			this.logger,
			false
		)({ pxe: this.pxe });
		// this.aztecNode = aztecNode;
		const accountManagers = accountKeys.map((ak: any) =>
			getSchnorrAccount(this.pxe, ak[0], ak[1], 1)
		);
		await Promise.all(accountManagers.map((a: AccountManager) => a.register()));
		this.wallets = await Promise.all(
			accountManagers.map((a: AccountManager) => a.getWallet())
		);
		this.wallets.forEach((w, i) =>
			this.logger.verbose(`Wallet ${i} address: ${w.getAddress()}`)
		);
		[this.aliceWallet, this.bobWallet] = this.wallets.slice(0, 2);
		[this.aliceAddress, this.bobAddress, this.sequencerAddress] =
			this.wallets.map((w) => w.getAddress());

		// this.aliceWallet = accounts[0];
		// this.bobWallet = accounts[1];
		// this.aliceAddress = this.aliceWallet.getAddress();
		// this.bobAddress = this.bobWallet.getAddress();
		// this.sequencerAddress = accounts[2].getAddress();

		// console.log(
		// 	"getCanonicalFeeJuice(): ",
		// 	getCanonicalFeeJuice().address.toString()
		// );

		this.feeJuiceContract = await FeeJuiceContract.at(
			getCanonicalFeeJuice().address,
			// AztecAddress.fromString(
			// 	"0x1abe6c7f5c4caf04cbf7556495e08ad9c0a225a5f9d33554ae07285b13c494d7"
			// ),
			this.aliceWallet
		);
		const bobInstance = await this.bobWallet.getContractInstance(
			this.bobAddress
		);
		if (!bobInstance) {
			throw new Error("Bob instance not found");
		}
		await this.aliceWallet.registerAccount(
			// accounts[1].getSecretKey(),
			accountKeys[1][0],
			computePartialAddress(bobInstance)
		);
		this.coinbase = EthAddress.random();

		const { publicClient, walletClient } = createL1Clients(
			L1_RPC_URL,
			MNEMONIC
		);
		this.feeJuiceBridgeTestHarness =
			await FeeJuicePortalTestingHarnessFactory.create({
				pxeService: this.pxe,
				publicClient: publicClient,
				walletClient: walletClient,
				wallet: this.aliceWallet,
				logger: this.logger,
			});
		// };
	}
	// async applyPublicDeployAccountsSnapshot() {
	// 	await this.snapshotManager.snapshot("public_deploy_accounts", () =>
	// 		ensureAccountsPubliclyDeployed(this.aliceWallet, this.wallets)
	// 	);
	// }

	async applyPublicDeployAccountsSnapshot() {
		ensureAccountsPubliclyDeployed(this.aliceWallet, this.wallets);
	}

	// async applyDeployFeeJuiceSnapshot() {
	// 	await this.snapshotManager.snapshot(
	// 		"deploy_fee_juice",
	// 		async (context) => {
	// 			await deployCanonicalFeeJuice(
	// 				new SignerlessWallet(
	// 					context.pxe,
	// 					new DefaultMultiCallEntrypoint(
	// 						context.aztecNodeConfig.l1ChainId,
	// 						context.aztecNodeConfig.version
	// 					)
	// 				)
	// 			);
	// 		},
	// 		async (_data, context) => {
	// 			this.feeJuiceContract = await FeeJuiceContract.at(
	// 				getCanonicalFeeJuice().address,
	// 				this.aliceWallet
	// 			);

	// 			this.getGasBalanceFn = getBalancesFn(
	// 				"⛽",
	// 				this.feeJuiceContract.methods.balance_of_public,
	// 				this.logger
	// 			);

	// 			const { publicClient, walletClient } = createL1Clients(
	// 				context.aztecNodeConfig.l1RpcUrl,
	// 				MNEMONIC
	// 			);
	// 			this.feeJuiceBridgeTestHarness =
	// 				await FeeJuicePortalTestingHarnessFactory.create({
	// 					aztecNode: context.aztecNode,
	// 					pxeService: context.pxe,
	// 					publicClient: publicClient,
	// 					walletClient: walletClient,
	// 					wallet: this.aliceWallet,
	// 					logger: this.logger,
	// 				});
	// 		}
	// 	);
	// }
	async applyDeployFeeJuiceSnapshot() {
		// async (context: any) => {
		// await deployCanonicalFeeJuice(
		// 	new SignerlessWallet(
		// 		this.pxe,
		// 		new DefaultMultiCallEntrypoint(
		// 			// context.aztecNodeConfig.l1ChainId,
		// 			31337,
		// 			1
		// 		)
		// 	)
		// );
		// };
		// async (_data: any, context: any) => {
		this.feeJuiceContract = await FeeJuiceContract.at(
			getCanonicalFeeJuice().address,
			// AztecAddress.fromString(
			// 	"0x1abe6c7f5c4caf04cbf7556495e08ad9c0a225a5f9d33554ae07285b13c494d7"
			// ),
			this.aliceWallet
		);

		console.log("feeJuiceContract: ", this.feeJuiceContract.address.toString());

		this.getGasBalanceFn = getBalancesFn(
			"⛽",
			this.feeJuiceContract.methods.balance_of_public,
			this.logger
		);

		const { publicClient, walletClient } = createL1Clients(
			L1_RPC_URL,
			MNEMONIC
		);
		this.feeJuiceBridgeTestHarness =
			await FeeJuicePortalTestingHarnessFactory.create({
				pxeService: this.pxe,
				publicClient: publicClient,
				walletClient: walletClient,
				wallet: this.aliceWallet,
				logger: this.logger,
			});
		// };
	}

	// async applyDeployBananaTokenSnapshot() {
	// 	await this.snapshotManager.snapshot(
	// 		"deploy_banana_token",
	// 		async () => {
	// 			const bananaCoin = await BananaCoin.deploy(
	// 				this.aliceWallet,
	// 				this.aliceAddress,
	// 				"BC",
	// 				"BC",
	// 				18n
	// 			)
	// 				.send()
	// 				.deployed();
	// 			this.logger.info(`BananaCoin deployed at ${bananaCoin.address}`);
	// 			return { bananaCoinAddress: bananaCoin.address };
	// 		},
	// 		async ({ bananaCoinAddress }) => {
	// 			this.bananaCoin = await BananaCoin.at(
	// 				bananaCoinAddress,
	// 				this.aliceWallet
	// 			);
	// 		}
	// 	);
	// }
	async applyDeployBananaTokenSnapshot() {
		// async () => {
		const bananaCoin = await BananaCoin.deploy(
			this.aliceWallet,
			this.aliceAddress,
			"BC",
			"BC",
			18n
		)
			.send()
			.deployed();
		this.logger.info(`BananaCoin deployed at ${bananaCoin.address}`);

		// 	};
		// async (bananaCoinAddress: AztecAddress) => {
		// this.bananaCoin = await BananaCoin.at(bananaCoinAddress, this.aliceWallet);
		this.bananaCoin = await BananaCoin.at(bananaCoin.address, this.aliceWallet);
		// };

		return { bananaCoinAddress: bananaCoin.address };
	}

	// async applyTokenAndFPC() {
	// 	await this.snapshotManager.snapshot(
	// 		"token_and_private_fpc",
	// 		async (context) => {
	// 			// Deploy token/fpc flavors for private refunds
	// 			const feeJuiceContract = this.feeJuiceBridgeTestHarness.l2Token;
	// 			expect(
	// 				await context.pxe.isContractPubliclyDeployed(feeJuiceContract.address)
	// 			).toBe(true);

	// 			const token = await TokenContract.deploy(
	// 				this.aliceWallet,
	// 				this.aliceAddress,
	// 				"PVT",
	// 				"PVT",
	// 				18n
	// 			)
	// 				.send()
	// 				.deployed();

	// 			this.logger.info(`Token deployed at ${token.address}`);

	// 			const privateFPCSent = PrivateFPCContract.deploy(
	// 				this.bobWallet,
	// 				token.address,
	// 				this.bobWallet.getAddress()
	// 			).send();
	// 			const privateFPC = await privateFPCSent.deployed();

	// 			this.logger.info(`PrivateFPC deployed at ${privateFPC.address}`);
	// 			await this.feeJuiceBridgeTestHarness.bridgeFromL1ToL2(
	// 				this.INITIAL_GAS_BALANCE,
	// 				this.INITIAL_GAS_BALANCE,
	// 				privateFPC.address
	// 			);

	// 			return {
	// 				tokenAddress: token.address,
	// 				privateFPCAddress: privateFPC.address,
	// 			};
	// 		},
	// 		async (data) => {
	// 			this.privateFPC = await PrivateFPCContract.at(
	// 				data.privateFPCAddress,
	// 				this.bobWallet
	// 			);
	// 			this.token = await TokenContract.at(
	// 				data.tokenAddress,
	// 				this.aliceWallet
	// 			);

	// 			const logger = this.logger;
	// 			this.getTokenBalanceFn = getBalancesFn(
	// 				"🕵️.private",
	// 				this.token.methods.balance_of_private,
	// 				logger
	// 			);
	// 		}
	// 	);
	// }

	async applyTokenAndFPC() {
		// async (context: any) => {
		// Deploy token/fpc flavors for private refunds
		const feeJuiceContract = this.feeJuiceBridgeTestHarness.l2Token;
		expect(
			await this.pxe.isContractPubliclyDeployed(feeJuiceContract.address)
		).toBe(true);

		const token = await TokenContract.deploy(
			this.aliceWallet,
			this.aliceAddress,
			"PVT",
			"PVT",
			18n
		)
			.send()
			.deployed();

		this.logger.info(`Token deployed at ${token.address}`);

		const privateFPCSent = PrivateFPCContract.deploy(
			this.bobWallet,
			token.address,
			this.bobWallet.getAddress()
		).send();
		const privateFPC = await privateFPCSent.deployed();

		this.logger.info(`PrivateFPC deployed at ${privateFPC.address}`);
		await this.feeJuiceBridgeTestHarness.bridgeFromL1ToL2(
			this.INITIAL_GAS_BALANCE,
			this.INITIAL_GAS_BALANCE,
			privateFPC.address
		);

		// return {
		// 	tokenAddress: token.address,
		// 	privateFPCAddress: privateFPC.address,
		// };
		//};
		// async (data: any) => {
		this.privateFPC = await PrivateFPCContract.at(
			privateFPC.address,
			this.bobWallet
		);
		this.token = await TokenContract.at(token.address, this.aliceWallet);

		const logger = this.logger;
		this.getTokenBalanceFn = getBalancesFn(
			"🕵️.private",
			this.token.methods.balance_of_private,
			logger
		);
		//};
	}

	// public async applyFPCSetupSnapshot() {
	// 	await this.snapshotManager.snapshot(
	// 		"fpc_setup",
	// 		async (context) => {
	// 			const feeJuiceContract = this.feeJuiceBridgeTestHarness.l2Token;
	// 			expect(
	// 				await context.pxe.isContractPubliclyDeployed(feeJuiceContract.address)
	// 			).toBe(true);

	// 			const bananaCoin = this.bananaCoin;
	// 			const bananaFPC = await FPCContract.deploy(
	// 				this.aliceWallet,
	// 				bananaCoin.address
	// 			)
	// 				.send()
	// 				.deployed();

	// 			this.logger.info(`BananaPay deployed at ${bananaFPC.address}`);

	// 			await this.feeJuiceBridgeTestHarness.bridgeFromL1ToL2(
	// 				this.INITIAL_GAS_BALANCE,
	// 				this.INITIAL_GAS_BALANCE,
	// 				bananaFPC.address
	// 			);

	// 			return {
	// 				bananaFPCAddress: bananaFPC.address,
	// 				feeJuiceAddress: feeJuiceContract.address,
	// 				l1FeeJuiceAddress: this.feeJuiceBridgeTestHarness.l1FeeJuiceAddress,
	// 			};
	// 		},
	// 		async (data, context) => {
	// 			const bananaFPC = await FPCContract.at(
	// 				data.bananaFPCAddress,
	// 				this.aliceWallet
	// 			);
	// 			this.bananaFPC = bananaFPC;

	// 			const logger = this.logger;
	// 			this.getBananaPublicBalanceFn = getBalancesFn(
	// 				"🍌.public",
	// 				this.bananaCoin.methods.balance_of_public,
	// 				logger
	// 			);
	// 			this.getBananaPrivateBalanceFn = getBalancesFn(
	// 				"🍌.private",
	// 				this.bananaCoin.methods.balance_of_private,
	// 				logger
	// 			);

	// 			this.getCoinbaseBalance = async () => {
	// 				const { walletClient } = createL1Clients(
	// 					context.aztecNodeConfig.l1RpcUrl,
	// 					MNEMONIC
	// 				);
	// 				const gasL1 = getContract({
	// 					address: data.l1FeeJuiceAddress.toString(),
	// 					abi: TestERC20Abi,
	// 					client: walletClient,
	// 				});
	// 				return await gasL1.read.balanceOf([this.coinbase.toString()]);
	// 			};
	// 		}
	// 	);
	// }

	public async applyFPCSetupSnapshot() {
		// async (context: any) => {
		const feeJuiceContract = this.feeJuiceBridgeTestHarness.l2Token;
		expect(
			await this.pxe.isContractPubliclyDeployed(feeJuiceContract.address)
		).toBe(true);

		const bananaCoin = this.bananaCoin;
		const bananaFPC = await FPCContract.deploy(
			this.aliceWallet,
			bananaCoin.address
		)
			.send()
			.deployed();

		this.logger.info(`BananaPay deployed at ${bananaFPC.address}`);

		await this.feeJuiceBridgeTestHarness.bridgeFromL1ToL2(
			this.INITIAL_GAS_BALANCE,
			this.INITIAL_GAS_BALANCE,
			bananaFPC.address
		);

		// return {
		// 	bananaFPCAddress: bananaFPC.address,
		// 	feeJuiceAddress: feeJuiceContract.address,
		// 	l1FeeJuiceAddress: this.feeJuiceBridgeTestHarness.l1FeeJuiceAddress,
		// };
		// };

		// async (data: any, context: any) => {
		// const bananaFPC = await FPCContract.at(
		// 	data.bananaFPCAddress,
		// 	this.aliceWallet
		// );
		this.bananaFPC = bananaFPC;

		const logger = this.logger;
		this.getBananaPublicBalanceFn = getBalancesFn(
			"🍌.public",
			this.bananaCoin.methods.balance_of_public,
			logger
		);
		this.getBananaPrivateBalanceFn = getBalancesFn(
			"🍌.private",
			this.bananaCoin.methods.balance_of_private,
			logger
		);

		// this.getCoinbaseBalance = async () => {
		const { walletClient } = createL1Clients(
			// context.aztecNodeConfig.l1RpcUrl,
			L1_RPC_URL,
			MNEMONIC
		);
		// const gasL1 = getContract({
		// 	address: this.feeJuiceBridgeTestHarness.l1FeeJuiceAddress.toString(),
		// 	abi: TestERC20Abi,
		// 	client: walletClient,
		// });
		// return await gasL1.read.balanceOf([this.coinbase.toString()]);
		// };
		// };
	}

	// public async applyFundAliceWithBananas() {
	// 	await this.snapshotManager.snapshot(
	// 		"fund_alice",
	// 		async () => {
	// 			await this.mintPrivateBananas(
	// 				this.ALICE_INITIAL_BANANAS,
	// 				this.aliceAddress
	// 			);
	// 			await this.bananaCoin.methods
	// 				.mint_public(this.aliceAddress, this.ALICE_INITIAL_BANANAS)
	// 				.send()
	// 				.wait();
	// 		},
	// 		() => Promise.resolve()
	// 	);
	// }
	public async applyFundAliceWithBananas() {
		await this.mintPrivateBananas(
			this.ALICE_INITIAL_BANANAS,
			this.aliceAddress
		);
		await this.bananaCoin.methods
			.mint_public(this.aliceAddress, this.ALICE_INITIAL_BANANAS)
			.send()
			.wait();
	}

	// public async applyFundAliceWithTokens() {
	// 	await this.snapshotManager.snapshot(
	// 		"fund_alice_with_tokens",
	// 		async () => {
	// 			await this.mintToken(this.ALICE_INITIAL_BANANAS);
	// 		},
	// 		() => Promise.resolve()
	// 	);
	// }
	public async applyFundAliceWithTokens() {
		await this.mintToken(this.ALICE_INITIAL_BANANAS);
	}

	// public async applyFundAliceWithFeeJuice() {
	//   await this.snapshotManager.snapshot(
	//     'fund_alice_with_fee_juice',
	//     async () => {
	//       await this.mintAndBridgeFeeJuice(this.aliceAddress, this.INITIAL_GAS_BALANCE);
	//     },
	//     () => Promise.resolve(),
	//   );
	// }
	public async applyFundAliceWithFeeJuice() {
		await this.mintAndBridgeFeeJuice(
			this.aliceAddress,
			this.INITIAL_GAS_BALANCE
		);
	}

	//   public async applySetupSubscription() {
	//     await this.snapshotManager.snapshot(
	//       'setup_subscription',
	//       async () => {
	//         // Deploy counter contract for testing with Bob as owner
	//         // Emitting the outgoing logs to Bob below since we need someone to emit them to.
	//         const counterContract = await CounterContract.deploy(this.bobWallet, 0, this.bobAddress, this.bobAddress)
	//           .send()
	//           .deployed();

	//         // Deploy subscription contract, that allows subscriptions for SUBSCRIPTION_AMOUNT of bananas
	//         const subscriptionContract = await AppSubscriptionContract.deploy(
	//           this.bobWallet,
	//           counterContract.address,
	//           this.bobAddress,
	//           this.bananaCoin.address,
	//           this.SUBSCRIPTION_AMOUNT,
	//           this.APP_SPONSORED_TX_GAS_LIMIT,
	//         )
	//           .send()
	//           .deployed();

	//         // Mint some Fee Juice to the subscription contract
	//         // Could also use bridgeFromL1ToL2 from the harness, but this is more direct
	//         await this.mintAndBridgeFeeJuice(subscriptionContract.address, this.INITIAL_GAS_BALANCE);
	//         return {
	//           counterContractAddress: counterContract.address,
	//           subscriptionContractAddress: subscriptionContract.address,
	//         };
	//       },
	//       async ({ counterContractAddress, subscriptionContractAddress }) => {
	//         this.counterContract = await CounterContract.at(counterContractAddress, this.bobWallet);
	//         this.subscriptionContract = await AppSubscriptionContract.at(subscriptionContractAddress, this.bobWallet);
	//       },
	//     );
	//   }
}

export const addAccounts =
	(numberOfAccounts: number, logger: DebugLogger, waitUntilProven = false) =>
	async ({ pxe }: { pxe: PXE }) => {
		// Generate account keys.
		// const accountKeys: [Fr, GrumpkinScalar][] = Array.from({
		// 	length: numberOfAccounts,
		// }).map((_) => [Fr.random(), GrumpkinScalar.random()]);

		// logger.verbose("Simulating account deployment...");
		// const provenTxs = await Promise.all(
		// 	accountKeys.map(async ([secretKey, signPk]) => {
		// 		const account = getSchnorrAccount(pxe, secretKey, signPk, 1);
		// 		const deployMethod = await account.getDeployMethod();

		// 		// const provenTx = await deployMethod.prove({
		// 		// 	contractAddressSalt: account.salt,
		// 		// 	skipClassRegistration: true,
		// 		// 	skipPublicDeployment: true,
		// 		// 	universalDeploy: true,
		// 		// });
		// 		const provenTx = deployMethod.send({
		// 			contractAddressSalt: account.salt,
		// 			skipClassRegistration: true,
		// 			skipPublicDeployment: true,
		// 			universalDeploy: true,
		// 		});
		// 		return provenTx;
		// 	})
		// );

		// logger.verbose("Deploying accounts...");
		// // const txs = await Promise.all(provenTxs.map((provenTx) => provenTx));

		// await Promise.all(
		// 	provenTxs.map((tx: any) =>
		// 		tx.wait({ interval: 0.1, proven: waitUntilProven })
		// 	)
		// );

		// return { accountKeys };
		const accountKeys: [Fr, GrumpkinScalar][] = Array.from({
			length: numberOfAccounts,
		}).map((_) => [Fr.random(), GrumpkinScalar.random()]);

		logger.verbose("Simulating account deployment...");
		const provenTxs = await Promise.all(
			accountKeys.map(async ([secretKey, signPk]) => {
				const account = getSchnorrAccount(pxe, secretKey, signPk, 1);
				const deployMethod = await account.getDeployMethod();

				const provenTx = await deployMethod.prove({
					contractAddressSalt: account.salt,
					skipClassRegistration: true,
					skipPublicDeployment: true,
					universalDeploy: true,
				});
				return provenTx;
			})
		);

		logger.verbose("Deploying accounts...");
		const txs = await Promise.all(provenTxs.map((provenTx) => provenTx.send()));
		await Promise.all(
			txs.map((tx) => tx.wait({ interval: 0.1, proven: waitUntilProven }))
		);

		return { accountKeys };
	};

export type BalancesFn = ReturnType<typeof getBalancesFn>;
export function getBalancesFn(
	symbol: string,
	method: ContractMethod,
	logger: any
): (
	...addresses: (AztecAddress | { address: AztecAddress })[]
) => Promise<bigint[]> {
	const balances = async (
		...addressLikes: (AztecAddress | { address: AztecAddress })[]
	) => {
		const addresses = addressLikes.map((addressLike) =>
			"address" in addressLike ? addressLike.address : addressLike
		);
		const b = await Promise.all(
			addresses.map((address) => method(address).simulate())
		);
		const debugString = `${symbol} balances: ${addresses
			.map((address, i) => `${address}: ${b[i]}`)
			.join(", ")}`;
		logger.verbose(debugString);
		return b;
	};

	return balances;
}
export async function ensureAccountsPubliclyDeployed(
	sender: Wallet,
	accountsToDeploy: Wallet[]
) {
	console.log("sender: ", sender.getAddress().toString());
	console.log(
		"accounts: ",
		accountsToDeploy.map((acc) => acc.getAddress().toString())
	);
	// We have to check whether the accounts are already deployed. This can happen if the test runs against
	// the sandbox and the test accounts exist
	const accountsAndAddresses = await Promise.all(
		accountsToDeploy.map(async (account) => {
			const address = account.getAddress();
			return {
				address,
				deployed: await sender.isContractPubliclyDeployed(address),
			};
		})
	);
	const instances = await Promise.all(
		accountsAndAddresses
			.filter(({ deployed }) => !deployed)
			.map(({ address }) => sender.getContractInstance(address))
	);
	const contractClass = getContractClassFromArtifact(
		SchnorrAccountContractArtifact
	);
	if (!(await sender.isContractClassPubliclyRegistered(contractClass.id))) {
		await (await registerContractClass(sender, SchnorrAccountContractArtifact))
			.send()
			.wait();
	}
	const batch = new BatchCall(sender, [
		...instances.map((instance) => deployInstance(sender, instance!).request()),
	]);
	await batch.send().wait();
}

// export async function deployCanonicalFeeJuice(pxe: PXE) {
// 	// "deploy" the Fee Juice as it contains public functions
// 	const feeJuicePortalAddress = (await pxe.getNodeInfo()).l1ContractAddresses
// 		.feeJuicePortalAddress;
// 	const node = await pxe.getNodeInfo();

// 	console.log(
// 		"fee juice addr: ",
// 		node.protocolContractAddresses.feeJuice.toString()
// 	);
// 	console.log("node version: ", node.nodeVersion);
// 	const canonicalFeeJuice = getCanonicalFeeJuice();
// 	// let canonicalFeeJuice = getCanonicalFeeJuice();
// 	// // let canonicalFeeJuice = getCanonicalProtocolContract(
// 	// // 	FeeJuiceContractArtifact,
// 	// // 	1
// 	// // );
// 	// canonicalFeeJuice.address = AztecAddress.fromString(
// 	// 	"0x1abe6c7f5c4caf04cbf7556495e08ad9c0a225a5f9d33554ae07285b13c494d7"
// 	// );

// 	if (
// 		await pxe.isContractClassPubliclyRegistered(
// 			canonicalFeeJuice.contractClass.id
// 		)
// 	) {
// 		//  getLogger().debug('Fee Juice already deployed');
// 		await expect(
// 			pxe.isContractPubliclyDeployed(canonicalFeeJuice.address)
// 		).resolves.toBe(true);
// 		return;
// 	}

// 	// const canonicalFeeJuice = await FeeJuiceContract.at(
// 	// 	// getCanonicalFeeJuice().address,
// 	// 	AztecAddress.fromString(
// 	// 		"0x1abe6c7f5c4caf04cbf7556495e08ad9c0a225a5f9d33554ae07285b13c494d7"
// 	// 	),
// 	// 	new SignerlessWallet(pxe)
// 	// );

// 	// Capsules will die soon, patience!
// 	const publicBytecode = canonicalFeeJuice.contractClass.packedBytecode;
// 	const encodedBytecode = bufferAsFields(
// 		publicBytecode,
// 		MAX_PACKED_PUBLIC_BYTECODE_SIZE_IN_FIELDS
// 	);

// 	await pxe.addCapsule(encodedBytecode);

// 	await pxe.registerContract(canonicalFeeJuice);
// 	const wallet = new SignerlessWallet(pxe);
// 	const feeJuice = await FeeJuiceContract.at(canonicalFeeJuice.address, wallet);

// 	await feeJuice.methods
// 		.deploy(
// 			canonicalFeeJuice.contractClass.artifactHash,
// 			canonicalFeeJuice.contractClass.privateFunctionsRoot,
// 			canonicalFeeJuice.contractClass.publicBytecodeCommitment,
// 			feeJuicePortalAddress
// 		)
// 		.send({
// 			fee: {
// 				paymentMethod: new NoFeePaymentMethod(),
// 				gasSettings: GasSettings.teardownless(),
// 			},
// 		})
// 		.wait();

// 	// getLogger().info(`Fee Juice publicly deployed at ${feeJuice.address}`);

// 	await expect(
// 		pxe.isContractClassPubliclyRegistered(feeJuice.instance.contractClassId)
// 	).resolves.toBe(true);
// 	await expect(
// 		pxe.getContractInstance(feeJuice.address)
// 	).resolves.toBeDefined();
// 	await expect(pxe.isContractPubliclyDeployed(feeJuice.address)).resolves.toBe(
// 		true
// 	);
// }

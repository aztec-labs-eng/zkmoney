/* eslint-disable */
/* Copied from the zkmoney-card c4-settlement-1 binding (CardVault.ts, generated there). Do not edit. */

import {
	type AbiType,
	type AztecAddressLike,
	type ContractArtifact,
	EventSelector,
	type FieldLike,
	loadContractArtifact,
	loadContractArtifactForPublic,
	type NoirCompiledContract,
	type OptionLike,
} from "@aztec-labs/aztec.js/abi";
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses";
import {
	Contract,
	ContractBase,
	type ContractFunctionInteraction,
	type ContractMethod,
	type ContractStorageLayout,
	type DeployInstantiationOptions,
	DeployMethod,
} from "@aztec-labs/aztec.js/contracts";
import { Fr } from "@aztec-labs/aztec.js/fields";
import type { Wallet } from "@aztec-labs/aztec.js/wallet";
import CardVaultContractArtifactJson from "./artifact/card_vault-CardVault.json" with {
	type: "json",
};
export const CardVaultContractArtifact = loadContractArtifact(
	CardVaultContractArtifactJson as NoirCompiledContract,
);

export type VaultEvent = {
	kind: bigint | number;
	amount: bigint | number;
	other: bigint | number;
	reference: FieldLike;
	address: AztecAddressLike;
	at: bigint | number;
};

/**
 * Type-safe interface for contract CardVault;
 */
export class CardVaultContract extends ContractBase {
	private constructor(address: AztecAddress, wallet: Wallet) {
		super(address, CardVaultContractArtifact, wallet);
	}

	/**
	 * Creates a contract instance.
	 * @param address - The deployed contract's address.
	 * @param wallet - The wallet to use when interacting with the contract.
	 * @returns A new Contract instance.
	 */
	public static at(address: AztecAddress, wallet: Wallet): CardVaultContract {
		return Contract.at(
			address,
			CardVaultContract.artifact,
			wallet,
		) as CardVaultContract;
	}

	/**
	 * Creates a tx to deploy a new instance of this contract.
	 * @param instantiation - Optional address-affecting parameters (salt, deployer / universalDeploy, publicKeys).
	 *                       Salt defaults to a random value; the deployer is locked lazily from the first send-time `from`.
	 */
	public static deploy(
		wallet: Wallet,
		token: AztecAddressLike,
		settlement_account: AztecAddressLike,
		registry: AztecAddressLike,
		rate_cap: bigint | number,
		user_change_delay: bigint | number,
		exit_delay: bigint | number,
		recovery_pk_x: FieldLike,
		recovery_pk_y: FieldLike,
		api_pk_x: FieldLike,
		api_pk_y: FieldLike,
		per_txn_cap: bigint | number,
		per_day_cap: bigint | number,
		instantiation?: DeployInstantiationOptions,
	) {
		return DeployMethod.create<CardVaultContract>(
			wallet,
			{
				artifact: CardVaultContractArtifact,
				postDeployCtor: (instance, wallet) =>
					CardVaultContract.at(instance.address, wallet),
				args: [
					token,
					settlement_account,
					registry,
					rate_cap,
					user_change_delay,
					exit_delay,
					recovery_pk_x,
					recovery_pk_y,
					api_pk_x,
					api_pk_y,
					per_txn_cap,
					per_day_cap,
				],
			},
			instantiation,
		);
	}

	/**
	 * Creates a tx to deploy a new instance of this contract using the specified constructor method.
	 */
	public static deployWithOpts<M extends keyof CardVaultContract["methods"]>(
		opts: {
			method?: M;
			wallet: Wallet;
			instantiation?: DeployInstantiationOptions;
		},
		...args: Parameters<CardVaultContract["methods"][M]>
	) {
		return DeployMethod.create<CardVaultContract>(
			opts.wallet,
			{
				artifact: CardVaultContractArtifact,
				postDeployCtor: (instance, wallet) =>
					CardVaultContract.at(instance.address, wallet),
				args,
				constructorNameOrArtifact: opts.method ?? "constructor",
			},
			opts.instantiation,
		);
	}

	/**
	 * Returns this contract's artifact.
	 */
	public static get artifact(): ContractArtifact {
		return CardVaultContractArtifact;
	}

	/**
	 * Returns this contract's artifact with public bytecode.
	 */
	public static get artifactForPublic(): ContractArtifact {
		return loadContractArtifactForPublic(
			CardVaultContractArtifactJson as NoirCompiledContract,
		);
	}

	public static get storage(): ContractStorageLayout<
		"params" | "keys" | "control" | "caps" | "exit_request" | "credit" | "rate"
	> {
		return {
			params: {
				slot: new Fr(1n),
			},
			keys: {
				slot: new Fr(2n),
			},
			control: {
				slot: new Fr(3n),
			},
			caps: {
				slot: new Fr(4n),
			},
			exit_request: {
				slot: new Fr(5n),
			},
			credit: {
				slot: new Fr(6n),
			},
			rate: {
				slot: new Fr(7n),
			},
		} as ContractStorageLayout<
			| "params"
			| "keys"
			| "control"
			| "caps"
			| "exit_request"
			| "credit"
			| "rate"
		>;
	}

	/** Type-safe wrappers for the public methods exposed by the contract. */
	declare public methods: {
		/** add_credit(amount: integer, reference: field) */
		add_credit: ((
			amount: bigint | number,
			reference: FieldLike,
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** cancel_exit() */
		cancel_exit: (() => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** constructor(token: struct, settlement_account: struct, registry: struct, rate_cap: integer, user_change_delay: integer, exit_delay: integer, recovery_pk_x: field, recovery_pk_y: field, api_pk_x: field, api_pk_y: field, per_txn_cap: integer, per_day_cap: integer) */
		constructor: ((
			token: AztecAddressLike,
			settlement_account: AztecAddressLike,
			registry: AztecAddressLike,
			rate_cap: bigint | number,
			user_change_delay: bigint | number,
			exit_delay: bigint | number,
			recovery_pk_x: FieldLike,
			recovery_pk_y: FieldLike,
			api_pk_x: FieldLike,
			api_pk_y: FieldLike,
			per_txn_cap: bigint | number,
			per_day_cap: bigint | number,
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** cosign_hash(vault: struct, controller: struct, amount: integer, nonce: field, expiry: integer) */
		cosign_hash: ((
			vault: AztecAddressLike,
			controller: AztecAddressLike,
			amount: bigint | number,
			nonce: FieldLike,
			expiry: bigint | number,
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** exit(amount: integer) */
		exit: ((amount: bigint | number) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** get_state() */
		get_state: (() => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** offchain_receive(messages: struct) */
		offchain_receive: ((
			messages: {
				ciphertext: FieldLike[];
				recipient: AztecAddressLike;
				tx_hash: OptionLike<FieldLike>;
				anchor_block_timestamp: bigint | number;
			}[],
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** public_dispatch(selector: field) */
		public_dispatch: ((selector: FieldLike) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** recover(new_controller: struct, nonce: field, signature: array) */
		recover: ((
			new_controller: AztecAddressLike,
			nonce: FieldLike,
			signature: FieldLike[],
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** recover_hash(vault: struct, new_controller: struct, nonce: field) */
		recover_hash: ((
			vault: AztecAddressLike,
			new_controller: AztecAddressLike,
			nonce: FieldLike,
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** request_caps(per_txn: integer, per_day: integer) */
		request_caps: ((
			per_txn: bigint | number,
			per_day: bigint | number,
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** request_controller(new_controller: struct) */
		request_controller: ((
			new_controller: AztecAddressLike,
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** request_exit(amount: integer) */
		request_exit: ((amount: bigint | number) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** set_card(card: field) */
		set_card: ((card: FieldLike) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** settle(amount: integer, reference: field) */
		settle: ((
			amount: bigint | number,
			reference: FieldLike,
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** sync_state(scope: struct) */
		sync_state: ((scope: AztecAddressLike) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;

		/** withdraw(amount: integer, nonce: field, expiry: integer, signature: array) */
		withdraw: ((
			amount: bigint | number,
			nonce: FieldLike,
			expiry: bigint | number,
			signature: FieldLike[],
		) => ContractFunctionInteraction) &
			Pick<ContractMethod, "selector">;
	};

	public static get events(): {
		VaultEvent: {
			abiType: AbiType;
			eventSelector: EventSelector;
			fieldNames: string[];
		};
	} {
		return {
			VaultEvent: {
				abiType: {
					kind: "struct",
					fields: [
						{
							name: "kind",
							type: {
								kind: "integer",
								sign: "unsigned",
								width: 8,
							},
						},
						{
							name: "amount",
							type: {
								kind: "integer",
								sign: "unsigned",
								width: 128,
							},
						},
						{
							name: "other",
							type: {
								kind: "integer",
								sign: "unsigned",
								width: 128,
							},
						},
						{
							name: "reference",
							type: {
								kind: "field",
							},
						},
						{
							name: "address",
							type: {
								kind: "struct",
								fields: [
									{
										name: "inner",
										type: {
											kind: "field",
										},
									},
								],
								path: "aztec::protocol_types::address::aztec_address::AztecAddress",
							},
						},
						{
							name: "at",
							type: {
								kind: "integer",
								sign: "unsigned",
								width: 64,
							},
						},
					],
					path: "CardVault::VaultEvent",
				},
				eventSelector: EventSelector.fromString("0xbe141a1a"),
				fieldNames: ["kind", "amount", "other", "reference", "address", "at"],
			},
		};
	}
}

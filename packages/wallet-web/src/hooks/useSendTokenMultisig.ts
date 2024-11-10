import { AztecAddress, ContractFunctionInteraction, Fr } from "@aztec/aztec.js";
import { TokenContract } from "@aztec/noir-contracts.js";
import { useState } from "react";
import { KernelAccountWalletWithKey, SIGN_KEY_TYPE } from "src/backend";
import { MultiSigService } from "src/backend/services/MultiSigService";

export const useSendTokenMultisig = (
	multisigService: MultiSigService | undefined
) => {
	const [sendTxHash, setTxHash] = useState<string | undefined>();
	const [multisigRequestHash, setMultisigRequestHash] = useState<
		string | undefined
	>();
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | undefined>();
	console.log("error: ", error);

	// instantiates multisigService here...? or take it from useAccount?

	const validateAddress = (address: string): boolean => {
		try {
			AztecAddress.fromString(address);
			return true;
		} catch {
			return false;
		}
	};

	const validateAmount = (amount: number): boolean => {
		return Number.isInteger(amount) && amount > 0;
	};

	const sendToken = async (
		wallet: KernelAccountWalletWithKey,
		token: string,
		to: string,
		amount: number,
		pub: boolean
	) => {
		if (!validateAddress(to)) {
			setError("Invalid recipient address.");
			return;
		}

		if (!validateAmount(amount)) {
			setError("Amount must be a positive integer.");
			return;
		}

		try {
			setError(undefined);
			setTxHash(undefined);
			setMultisigRequestHash(undefined);
			setIsLoading(true);

			const tokenContract = await TokenContract.at(
				AztecAddress.fromString(token),
				wallet
			);

			let method: ContractFunctionInteraction;
			if (pub) {
				// ContractFunctionInteraction
				method = tokenContract.methods.transfer_public(
					wallet.getAddress(),
					AztecAddress.fromString(to),
					BigInt(amount), // Fr.fromString() doesn't work
					0
				);
			} else {
				method = tokenContract.methods.transfer(
					AztecAddress.fromString(to),
					BigInt(amount)
				);
			}

			console.log("sentTx: ", method);

			if (wallet.getSigningType() === SIGN_KEY_TYPE.MULTISIG) {
				await sendMultisigRequest(wallet, method);
				return;
			} else {
				const tx = await method.send().wait();
				console.log("sent");
				setTxHash(tx.txHash.toString());
			}
		} catch (err) {
			console.log("err: ", err);
			setError("Something went wrong");
		} finally {
			setIsLoading(false);
		}
	};

	const shieldToken = async (
		wallet: KernelAccountWalletWithKey,
		token: string,
		to: string,
		amount: number
	) => {
		if (!validateAddress(to)) {
			setError("Invalid recipient address.");
			return;
		}

		if (!validateAmount(amount)) {
			setError("Amount must be a positive integer.");
			return;
		}

		try {
			setError(undefined);
			setTxHash(undefined);
			setMultisigRequestHash(undefined);
			setIsLoading(true);

			const tokenContract = await TokenContract.at(
				AztecAddress.fromString(token),
				wallet
			);

			const sentTx = tokenContract.methods
				.shield(
					wallet.getAddress(),
					AztecAddress.fromString(to),
					BigInt(amount),
					Fr.random()
				)
				.send();

			console.log("sentTx: ", sentTx);

			const tx = await sentTx.wait();
			console.log("sent");
			setTxHash(tx.txHash.toString());
		} catch (err: unknown) {
			console.log("err: ", err);
			setError("Something went wrong");
		} finally {
			setIsLoading(false);
		}
	};

	const unshieldToken = async (
		wallet: KernelAccountWalletWithKey,
		token: string,
		to: string,
		amount: number
	) => {
		if (!validateAddress(to)) {
			setError("Invalid recipient address.");
			return;
		}

		if (!validateAmount(amount)) {
			setError("Amount must be a positive integer.");
			return;
		}

		try {
			setError(undefined);
			setTxHash(undefined);
			setMultisigRequestHash(undefined);
			setIsLoading(true);

			const tokenContract = await TokenContract.at(
				AztecAddress.fromString(token),
				wallet
			);

			const sentTx = tokenContract.methods
				.unshield(
					wallet.getAddress(),
					AztecAddress.fromString(to),
					BigInt(amount),
					0
				)
				.send();

			console.log("sentTx: ", sentTx);

			const tx = await sentTx.wait();
			console.log("sent");
			setTxHash(tx.txHash.toString());
		} catch (err: unknown) {
			console.log("err: ", err);
			setError("Something went wrong");
		} finally {
			setIsLoading(false);
		}
	};

	const sendMultisigRequest = async (
		wallet: KernelAccountWalletWithKey,
		contractFunctionInteraction: ContractFunctionInteraction
	) => {
		if (!multisigService) {
			setError("Multisig service not found");
			return;
		}

		const txCreated = await contractFunctionInteraction.create();

		const outerHash = txCreated.authWitnesses[0].requestHash;

		multisigService.getMultisigStorage().addRequest(
			wallet.getAddress(),
			outerHash,
			// contractFunctionInteraction.request() // functionCall
			txCreated
		);

		setMultisigRequestHash(outerHash.toString());
	};
	return {
		sendTxHash,
		multisigRequestHash,
		isLoading,
		error,
		setError,
		sendToken,
		shieldToken,
		unshieldToken,
	};
};

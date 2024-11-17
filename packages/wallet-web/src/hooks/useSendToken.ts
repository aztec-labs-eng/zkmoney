import {
	AccountWallet,
	AztecAddress,
	computeSecretHash,
	FieldsOf,
	Fr,
	TxReceipt,
} from "@aztec/aztec.js";
import { TokenContract } from "@aztec/noir-contracts.js";
import { useState } from "react";
import { TokenService } from "src/backend";

// TODO:
// import acc token service
// and use calls from token service

export const useSendToken = (tokenService: TokenService | undefined) => {
	const [sendTxHash, setTxHash] = useState<string | undefined>();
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
		wallet: AccountWallet,
		token: string,
		to: string,
		amount: number,
		pub: boolean
	): Promise<FieldsOf<TxReceipt> | undefined> => {
		if (!tokenService) return;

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
			setIsLoading(true);

			const tokenContract = await TokenContract.at(
				AztecAddress.fromString(token),
				wallet
			);

			let sentTx;
			if (pub) {
				sentTx = tokenContract.methods
					.transfer_public(
						wallet.getAddress(),
						AztecAddress.fromString(to),
						BigInt(amount), // Fr.fromString() doesn't work
						0
					)
					.send();
			} else {
				sentTx = tokenContract.methods
					.transfer(AztecAddress.fromString(to), BigInt(amount))
					.send();
			}

			console.log("sentTx: ", sentTx);

			const tx = await sentTx.wait();
			console.log("sent");
			setTxHash(tx.txHash.toString());
			return tx;
		} catch (err) {
			console.log("err: ", err);
			setError("Something went wrong");
		} finally {
			setIsLoading(false);
		}
	};

	const shieldToken = async (
		wallet: AccountWallet,
		token: string,
		amount: number
	): Promise<FieldsOf<TxReceipt> | undefined> => {
		if (!tokenService) return;

		if (!validateAmount(amount)) {
			setError("Amount must be a positive integer.");
			return;
		}

		try {
			setError(undefined);
			setTxHash(undefined);
			setIsLoading(true);

			const tokenContract = await TokenContract.at(
				AztecAddress.fromString(token),
				wallet
			);

			const secret = Fr.random();
			const secretHash = computeSecretHash(secret);

			const sentTx = await tokenContract.methods
				.shield(wallet.getAddress(), BigInt(amount), secretHash, 0)
				.send()
				.wait();

			console.log("sentTx: ", sentTx);

			setTxHash(sentTx.toString());

			// TODO: redeem shield as temp solution
			// we are not sure if this step is needed in testnet.
			// apparently, aztec is trying to eliminate redeeming shields
			// const note = await addPendingShieldNoteToPXE(
			// 	wallet.getAddress(),
			// 	AztecAddress.fromString(token),
			// 	BigInt(amount),
			// 	secretHash,
			// 	sentTx.txHash
			// );

			// await redeemShieldWithTestAcc(note, secret);

			return sentTx;
		} catch (err: unknown) {
			console.log("err: ", err);
			setError("Something went wrong");
		} finally {
			setIsLoading(false);
		}
	};

	const unshieldToken = async (
		wallet: AccountWallet,
		token: string,
		to: string,
		amount: number
	): Promise<FieldsOf<TxReceipt> | undefined> => {
		if (!tokenService) return;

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
			return tx;
		} catch (err: unknown) {
			console.log("err: ", err);
			setError("Something went wrong");
		} finally {
			setIsLoading(false);
		}
	};

	return {
		sendTxHash,
		isLoading,
		error,
		setError,
		sendToken,
		shieldToken,
		unshieldToken,
	};
};

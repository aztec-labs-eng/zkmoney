import { useEffect, useState } from "react";
import { Fr } from "@aztec/aztec.js";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";
import { deriveEncryptionKey } from "../sdk/utils/deriveEncryptionKey";
import { KernelAccountWalletWithKey } from "../sdk/kernel/KernelAccountWalletWithKey";
import { useCreateAccount } from "./useCreateAccount";
// import { getPubkeyByCredentialId } from "../sdk/webauthn/webauthn";

// web3Auth
// help Header

export const useAccount = () => {
	const { web3Auth, provider, isConnected } = useWeb3Auth();
	const { getAccountContract } = useCreateAccount();
	const [encryptionKey, setEncryptionKey] = useState<Fr>();
	const [account, setAccount] = useState<KernelAccountWalletWithKey | null>();

	console.log("isConnected: ", isConnected);
	console.log("provider: ", provider);
	console.log("web3Auth: ", web3Auth);
	console.log("provider: ", provider);

	useEffect(() => {
		console.log("useEffect in useAccount...");

		const initAccount = async () => {
			if (account) {
				return;
			}
			// const pubkey = await getPubkeyByCredentialId([
			// 	"lAhA4eB4-rmrxqJlMv8qOQttqzkWMj-LfMrA9R90mhY",
			// ]);
			// console.log("pubkey: ", pubkey);
			// account exists
			if (provider && isConnected) {
				if (encryptionKey) {
					// TODO: name should be defined by user
					// TOOD: may be better to create a modal for this

					const account = await getAccountContract(encryptionKey);
					console.log("account: ", account);
					setAccount(account);
				} else {
					recoverAccount();
				}
			}
		};

		initAccount();
	}, [provider, encryptionKey, isConnected]);

	// web3Auth
	// provider/
	// encryption key = NA
	const recoverAccount = async () => {
		console.log("recoverAccount...");
		if (!web3Auth) {
			throw new Error("Web3Auth not initialized");
		}

		if (!provider) {
			throw new Error("Provider not found");
		}

		const privateKey = await provider.request({
			method: "private_key",
		});

		console.log("privateKey: ", privateKey);

		if (!privateKey) {
			throw new Error("Failed to fetch Web3Auth PrivateKey");
		}

		const encryptionKey = deriveEncryptionKey(privateKey as string);
		console.log("encryptionKey: ", encryptionKey.toString());
		setEncryptionKey(encryptionKey);
	};

	// web3Auth
	// provider
	// encryption key = NA
	// should manually be called
	const createAccount = async () => {
		console.log("createAccount...");
		if (!web3Auth) {
			throw new Error("Web3Auth not initialized");
		}

		const web3authProvider = await web3Auth.connect();
		if (!web3authProvider) {
			return;
		}

		const privateKey = await web3authProvider.request({
			method: "private_key",
		});

		console.log("privateKey: ", privateKey);

		if (!privateKey) {
			throw new Error("Failed to fetch Web3Auth PrivateKey");
		}

		const encryptionKey = deriveEncryptionKey(privateKey as string);
		setEncryptionKey(encryptionKey);
	};

	const removeAccount = async () => {
		console.log("removeAccount...");
		if (!web3Auth) {
			throw new Error("Web3Auth not initialized");
		}
		await web3Auth.logout();
		setAccount(null);
	};

	return {
		account,
		createAccount,
		removeAccount,
	};
};

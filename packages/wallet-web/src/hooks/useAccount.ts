import { useEffect, useRef, useState } from "react";
import { Fr } from "@aztec/aztec.js";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";
import {
	AccountStorage,
	WebAuthnService,
	ENC_KEY_TYPE,
	SIGN_KEY_TYPE,
	KernelAccountWalletWithKey,
	deployAndGetKernelAccountWallet,
	getKernelAccountWalletWithKey,
	deriveMasterSecretKey,
} from "src/backend";
import { pxe, getWebAuthnModule } from "src/utils";

export const useAccount = () => {
	const { web3Auth, provider, isConnected } = useWeb3Auth();
	const [masterSecretKey, setMasterSecretKey] = useState<Fr | undefined>(
		undefined
	);
	const [account, setAccount] = useState<KernelAccountWalletWithKey | null>();

	// Create a single instance of AccountStorage using useRef
	const accountStorageRef = useRef<AccountStorage>(new AccountStorage());
	const accountStorage = accountStorageRef.current;
	const webAuthnServiceRef = useRef<WebAuthnService | null>(null);

	console.log("isConnected: ", isConnected);
	console.log("provider: ", provider);
	console.log("web3Auth: ", web3Auth);
	console.log("provider: ", provider);
	console.log("masterSecretKey in useAccount: ", masterSecretKey?.toString());
	console.log("account in useAccount: ", account?.getAddress().toString());

	useEffect(() => {
		const initializeWebAuthnService = async () => {
			try {
				const webAuthnModule = await getWebAuthnModule();
				webAuthnServiceRef.current = new WebAuthnService(
					webAuthnModule,
					accountStorage
				);
				console.log("WebAuthnService initialized.");
			} catch (error) {
				console.error("Failed to initialize WebAuthnService:", error);
			}
		};

		initializeWebAuthnService();
	}, [accountStorage]);

	useEffect(() => {
		console.log("useEffect in useAccount...");

		const initAccount = async () => {
			if (account) {
				return;
			}

			// account exists
			if (provider && isConnected) {
				if (!webAuthnServiceRef.current) {
					console.warn("WebAuthnService not initialized yet.");
					return;
				}

				if (masterSecretKey) {
					console.log("loading account storage...");
					if (accountStorage.getTotalAccountLen() !== 0) {
						console.log("loading account...");
						const account = await getAccountContract(
							accountStorage,
							masterSecretKey
						);
						console.log("account: ", account.getAddress().toString());
						setAccount(account);
					}
				} else {
					recoverAccount();
				}
			}
		};

		initAccount();
	}, [provider, masterSecretKey, isConnected]);

	//// External functions ////

	// TODO: should allow for using diff web3auth cred for new accs
	const createAccount = async () => {
		console.log("createAccount...");
		const latestIndex = accountStorage.getTotalAccountLen();
		const masterSecretKey = await getMasterSecretKey(latestIndex);

		const account = await createAccountContract(
			accountStorage,
			masterSecretKey
		);
		console.log("account: ", account.getAddress().toString());

		if (account) {
			setMasterSecretKey(masterSecretKey);
			setAccount(account);
		}

		accountStorage.setCurrentIndex(latestIndex);
	};

	const getMasterSecretKey = async (index: number) => {
		if (!web3Auth) throw new Error("Web3Auth not initialized");

		let _provider = provider;
		if (!_provider) {
			_provider = await web3Auth.connect();
		}

		if (!_provider) throw new Error("Provider not found");

		const privateKey = await _provider.request({
			method: "private_key",
		});

		console.log("entropy from web3auth: ", privateKey);

		if (!privateKey) throw new Error("Failed to fetch Web3Auth PrivateKey");

		return deriveMasterSecretKey(privateKey as string, index);
	};

	const removeAccount = async () => {
		console.log("removeAccount...");
		if (!web3Auth) throw new Error("Web3Auth not initialized");

		await web3Auth.logout();
		setAccount(null);

		// TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
	};

	const switchAccount = async (
		_index: number
	): Promise<KernelAccountWalletWithKey | undefined> => {
		console.log("switchAccount...");

		const currentIndex = accountStorage.getcurrentIndex();

		if (currentIndex === _index) {
			return account ? account : undefined;
		}

		accountStorage.setCurrentIndex(_index);
		const newAccount = await getAccountContract(accountStorage);
		console.log(
			"newAccount in switchAccount: ",
			newAccount.getAddress().toString()
		);
		setAccount(newAccount);
	};

	//// Internal functions ////

	// Set master secret key and update account storage
	// Actual recovery happens in the initAccount function in the useEffect
	const recoverAccount = async () => {
		console.log("recoverAccount...");

		const currentIndex = accountStorage.getcurrentIndex();
		console.log("currentIndex in recoverAccount: ", currentIndex);
		if (currentIndex === null) {
			console.error("no current index found");
			return;
		}

		const masterSecretKey = await getMasterSecretKey(currentIndex);
		setMasterSecretKey(masterSecretKey);

		accountStorage.setWeb3AuthKey(currentIndex, masterSecretKey.toString());
	};

	const getAccountContract = async (
		accountStorage: AccountStorage,
		_encryptionKey?: Fr
	) => {
		const webAuthnAuthenticator =
			await webAuthnServiceRef.current?.getWebAuthnAuthenticator();

		if (!webAuthnAuthenticator)
			throw new Error("Failed to get WebAuthn authenticator");

		console.log(
			"webAuthnAuthenticator: ",
			webAuthnAuthenticator.getAddress().toString()
		);

		console.log(
			"webAuthnAuthenticator data: ",
			webAuthnAuthenticator.getCredentialId(),
			webAuthnAuthenticator.getUserId(),
			webAuthnAuthenticator.getPubkey().toString("hex")
		);

		const web3authkey =
			accountStorage.getCurrentAccount()?.encKeyConfig.web3authKey;

		const encryptionKey = _encryptionKey ?? Fr.fromString(web3authkey ?? "");

		const kernelAccount = await getKernelAccountWalletWithKey(
			pxe,
			encryptionKey,
			webAuthnAuthenticator,
			0
		);

		return kernelAccount;
	};

	const createAccountContract = async (
		accountStorage: AccountStorage,
		encryptionKey: Fr
	) => {
		console.log("createAccountContract...");
		const webAuthnAuthenticator =
			await webAuthnServiceRef.current?.createWebAuthnAuthenticator();

		if (!webAuthnAuthenticator)
			throw new Error("Failed to create WebAuthn authenticator");

		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			encryptionKey,
			webAuthnAuthenticator,
			0
		);

		accountStorage.addAccount({
			address: kernelAccount.getCompleteAddress().toString(),
			encKeyConfig: {
				type: ENC_KEY_TYPE.WEB3AUTH,
				manualKey: "",
				web3authKey: encryptionKey.toString(),
			},
			signKeyConfig: {
				type: SIGN_KEY_TYPE.WEB_AUTHN,
				webauthnData: {
					userId: webAuthnAuthenticator.getUserId(),
					credentialId: webAuthnAuthenticator.getCredentialId(),
					pubkey: webAuthnAuthenticator.getPubkey().toString("hex"),
				},
				ecdsaKey: "",
				schnorrKey: "",
			},
		});

		return kernelAccount;
	};

	return {
		account,
		createAccount,
		removeAccount,
		switchAccount,
	};
};

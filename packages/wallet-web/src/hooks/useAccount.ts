import { useEffect, useRef, useState } from "react";
import { Fr } from "@aztec/aztec.js";
import {
	AccountStorage,
	ENC_KEY_TYPE,
	SIGN_KEY_TYPE,
	deployAndGetKernelAccountWallet,
	TransactionService,
	KernelAccountWalletWithKey,
	getKernelAccountWalletWithKey,
	deriveMasterSecretKeyFromMnemonic,
} from "src/backend";
import { deployTestAccounts } from "src/utils";
import { useConfigContext } from "src/contexts";
import { useWeb3AuthHook, useWebAuthn, useManualKey } from "./index";

// TODO: rm web3uathn keys from acc contract constructor
// which makes unnecessary to pass it every time recoverying kernel acc instance

export const useAccount = () => {
	// states
	const [accountExists, setAccountExists] = useState<boolean>(true);
	const [encKeyType, setEncKeyType] = useState<ENC_KEY_TYPE>(
		ENC_KEY_TYPE.WEB3AUTH
	);
	console.log("encKeyType in useAccount: ", encKeyType);
	const [masterSecretKey, setMasterSecretKey] = useState<Fr | undefined>(
		undefined
	);
	const [pendingMasterSecretKey, setPendingMasterSecretKey] = useState<
		Fr | undefined
	>(undefined);

	const [kernelAccount, setKernelAccount] = useState<
		KernelAccountWalletWithKey | undefined
	>();

	// services
	const accountStorageRef = useRef<AccountStorage>(new AccountStorage());
	const accountStorage = accountStorageRef.current;
	const [transactionService, setTransactionService] =
		useState<TransactionService | null>(null);

	// hooks
	const { pxe } = useConfigContext();
	const {
		webAuthnService,
		webAuthnAuthenticator,
		createWebAuthn,
		recoverWebAuthn,
	} = useWebAuthn(accountStorage);
	const { isWeb3AuthReady, getWeb3AuthSecretKey } = useWeb3AuthHook(
		kernelAccount ? true : false,
		encKeyType,
		accountExists
	);
	const {
		password,
		confirmPassword,
		passwordReady,
		mnemonic,
		getManualSecretKey,
		handlePasswordChange,
		createManualSecretKey,
		checkMnemonicExistsForPassword,
		checIskEncryptedMnemonicStored,
		storeMnemonic,
	} = useManualKey(accountStorage, encKeyType);

	console.log("masterSecretKey in useAccount: ", masterSecretKey?.toString());
	console.log(
		"kernelAccount in useAccount: ",
		kernelAccount?.getAddress().toString()
	);

	useEffect(() => {
		if (!pxe) return;
		deployTestAccounts(pxe);
	}, [pxe]);

	useEffect(() => {
		const initializeAccountTransactionService = () => {
			if (!accountStorage) return;
			const _accountTransactionService = new TransactionService(accountStorage);
			setTransactionService(_accountTransactionService);
		};

		initializeAccountTransactionService();
	}, [accountStorage, pxe]);

	// call updateKernelAccount when accountStorage, masterSecretKey, or isWeb3AuthReady changes
	useEffect(() => {
		if (accountStorage) {
			updateKernelAccount();
		}
	}, [
		accountStorage,
		masterSecretKey,
		isWeb3AuthReady,
		passwordReady,
		webAuthnService,
		encKeyType,
	]);

	// keep calling updateKernelAccount when kernelAccount is undefined and accountExists is true
	useEffect(() => {
		const intervalId = setInterval(() => {
			const _updateKernelAccount = async () => {
				if (kernelAccount === undefined && accountExists && accountStorage) {
					console.log("Attempting to initialize account...");
					await updateKernelAccount();
				}
			};
			_updateKernelAccount();
		}, 5000);

		return () => clearInterval(intervalId);
	}, [
		kernelAccount,
		accountExists,
		accountStorage,
		masterSecretKey,
		isWeb3AuthReady,
		passwordReady,
		webAuthnService,
		encKeyType,
	]);

	//// Internal functions ////

	const updateKernelAccount = async () => {
		console.log("updateKernelAccount...");
		console.log(
			"[updateKernelAccount] masterSecretKey: ",
			masterSecretKey?.toString()
		);

		if (masterSecretKey) {
			console.log("loading kernelAccount storage...");
			if (accountStorage.getTotalAccountLen() !== 0) {
				console.log("loading kernelAccount...");
				const kernelAccount = await getAccountContract(masterSecretKey);
				console.log("kernelAccount: ", kernelAccount?.getAddress().toString());
				setKernelAccount(kernelAccount);
			}
		} else {
			recoverSecretKey();
		}
	};

	const getSecretKey = async (index: number) => {
		const account = accountStorage.getAccount(index);
		if (!account) {
			console.error("account not found");
			return;
		}

		const accountEncKeyType = account.encKeyConfig.type;
		console.log("accountEncKeyType in getSecretKey: ", accountEncKeyType);
		let masterSecretKey;
		if (accountEncKeyType === ENC_KEY_TYPE.MANUAL) {
			console.log("1");
			setEncKeyType(ENC_KEY_TYPE.MANUAL);
			console.log("passwordReady: ", passwordReady);
			if (passwordReady) {
				console.log("2");
				// masterSecretKey = await accountStorage.getSecretKey(password);
				masterSecretKey = await getManualSecretKey();
			}
		} else if (accountEncKeyType === ENC_KEY_TYPE.WEB3AUTH) {
			setEncKeyType(ENC_KEY_TYPE.WEB3AUTH);
			console.log("isWeb3AuthReady: ", isWeb3AuthReady);
			// if (isWeb3AuthReady) {
			console.log("A");
			masterSecretKey = await getWeb3AuthSecretKey(index);
			// }
		} else {
			console.error("invalid encKeyType");
			return;
		}

		return masterSecretKey;
	};

	const getAccountContract = async (secretKey: Fr) => {
		console.log("getAccountContract...");
		console.log("secretKey in getAccountContract: ", secretKey.toString());
		const currentAccount = accountStorage.getCurrentAccount();
		if (!currentAccount) {
			console.error("currentAccount not found");
			return;
		}

		if (!pxe) {
			console.error("pxe not found");
			return;
		}

		let authenticator;
		console.log("0");
		if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.WEB_AUTHN) {
			console.log("1");
			if (!webAuthnService) return;
			console.log("2");
			authenticator = await webAuthnService.getWebAuthnAuthenticator();
			console.log("3");
			console.log("authenticator in getAccountContract: ", authenticator);
		} else if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.MULTISIG) {
			// NOT SUPPORTED YET
		}

		if (!authenticator) throw new Error("Invalid account type");

		try {
			const kernelAccount = await getKernelAccountWalletWithKey(
				pxe,
				secretKey,
				authenticator,
				0
			);

			return kernelAccount;
		} catch (error) {
			console.error("Failed to get kernel account: ", error);
			return;
		}
	};

	//// External functions ////

	const createSecretKey = async (isManualSecretKey: boolean) => {
		const latestIndex = accountStorage.getTotalAccountLen();
		console.log("latestIndex in createSecretKey: ", latestIndex);
		let pendingMasterSecretKey;
		console.log("isManualSecretKey: ", isManualSecretKey);

		if (isManualSecretKey) {
			console.log("1");
			pendingMasterSecretKey = await createManualSecretKey(latestIndex);
		} else {
			console.log("2");
			pendingMasterSecretKey = await getWeb3AuthSecretKey(latestIndex);
		}

		console.log(
			"pendingMasterSecretKey in createSecretKey: ",
			pendingMasterSecretKey?.toString()
		);

		setPendingMasterSecretKey(pendingMasterSecretKey);
	};

	// TODO: should allow for using dif	f web3auth cred for new accs
	const createAccount = async (name: string) => {
		console.log("createAccount...");
		const latestIndex = accountStorage.getTotalAccountLen();
		console.log("latestIndex in createAccount: ", latestIndex);

		if (!pxe) {
			console.error("pxe not found");
			return;
		}

		if (!pendingMasterSecretKey) {
			console.error("pendingMasterSecretKey not found");
			return;
		}

		if (!webAuthnAuthenticator) {
			console.error("Failed to create WebAuthn authenticator");
			return;
		}

		// TODO: try catch?
		try {
			const kernelAccount = await deployAndGetKernelAccountWallet(
				pxe,
				pendingMasterSecretKey,
				webAuthnAuthenticator,
				0 // TODO: use secret key as salt?
			);

			console.log("7");
			console.log(
				"kernelAccount in createAccount: ",
				kernelAccount?.getAddress().toString()
			);

			console.log("encKeyType in createAccount: ", encKeyType);

			if (kernelAccount) {
				accountStorage.addAccount({
					name,
					address: kernelAccount.getCompleteAddress().toString(),
					encKeyConfig: {
						type: encKeyType,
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
					tokens: [],
					transactions: [],
				});

				setMasterSecretKey(pendingMasterSecretKey);
				setKernelAccount(kernelAccount);
				accountStorage.setCurrentIndex(latestIndex);
				storeMnemonic();
			}
		} catch (error) {
			console.error("Failed to create account: ", error);
		}
	};

	// TODO: should allow for using dif	f web3auth cred for new accs
	const importAccount = async (name: string, confirmationWords?: string[]) => {
		console.log("importAccount...");
		const latestIndex = accountStorage.getTotalAccountLen();
		console.log("latestIndex in importAccount: ", latestIndex);

		if (!pxe) {
			console.error("pxe not found");
			return;
		}

		let secretMasterKey;
		if (encKeyType === ENC_KEY_TYPE.MANUAL) {
			console.log("confirmationWords in importAccount: ", confirmationWords);
			if (confirmationWords && confirmationWords.length === 12) {
				secretMasterKey = deriveMasterSecretKeyFromMnemonic(
					confirmationWords.join(" "),
					0
				);
				console.log(
					"secretMasterKey in importAccount: ",
					secretMasterKey?.toString()
				);
			} else {
				console.error("confirmationWords not found");
				return;
			}
		} else {
			if (!pendingMasterSecretKey) {
				console.error("pendingMasterSecretKey not found");
				return;
			}

			secretMasterKey = pendingMasterSecretKey;
		}

		if (!webAuthnAuthenticator) {
			console.error("Failed to create WebAuthn authenticator");
			return;
		}

		// TODO: try catch?
		try {
			const kernelAccount = await getKernelAccountWalletWithKey(
				pxe,
				secretMasterKey,
				webAuthnAuthenticator,
				0 // TODO: use secret key as salt?
			);

			console.log("7");
			console.log(
				"kernelAccount in importAccount: ",
				kernelAccount?.getAddress().toString()
			);

			console.log("encKeyType in importAccount: ", encKeyType);

			if (kernelAccount) {
				accountStorage.addAccount({
					name,
					address: kernelAccount.getCompleteAddress().toString(),
					encKeyConfig: {
						type: encKeyType,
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
					tokens: [],
					transactions: [],
				});

				setMasterSecretKey(secretMasterKey);
				setKernelAccount(kernelAccount);
				accountStorage.setCurrentIndex(latestIndex);

				if (confirmationWords && encKeyType === ENC_KEY_TYPE.MANUAL) {
					storeMnemonic(confirmationWords.join(""));
				}
			}
		} catch (error) {
			console.error("Failed to create account: ", error);
		}
	};

	const removeAccount = async () => {
		console.log("removeAccount...");
		// if (!web3Auth) throw new Error("Web3Auth not initialized");

		// await web3Auth.logout();
		setKernelAccount(undefined);

		// TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
	};

	const switchAccount = async (
		_index: number
	): Promise<KernelAccountWalletWithKey | undefined> => {
		console.log("switchAccount...");
		console.log("_index in switchAccount: ", _index);

		const currentIndex = accountStorage.getcurrentIndex();
		console.log("currentIndex in switchAccount: ", currentIndex);

		if (currentIndex === _index) {
			return kernelAccount ? kernelAccount : undefined;
		} else if (currentIndex === null) {
			console.error("currentIndex not found");
			return;
		}

		// this change should come first. otherwise, the secret key will be different in the following processes
		accountStorage.setCurrentIndex(_index);

		const masterSecretKey = await getSecretKey(_index);
		console.log(
			"masterSecretKey in switchAccount: ",
			masterSecretKey?.toString()
		);

		if (!masterSecretKey) return;
		setMasterSecretKey(masterSecretKey); // necessary?

		const newAccount = await getAccountContract(masterSecretKey);
		console.log(
			"newAccount in switchAccount: ",
			newAccount?.getAddress().toString()
		);
		console.log("newAccount in switchAccount: ", newAccount);

		setKernelAccount(newAccount);
	};

	//// Internal functions ////

	// Set master secret key and update kernelAccount storage
	// Actual recovery happens in the updateKernelAccount function in the useEffect
	const recoverSecretKey = async () => {
		console.log("recoverSecretKey...");

		if (!accountStorage) {
			console.error("[recoverSecretKey] accountStorage not found");
			return;
		}

		const currentIndex = accountStorage.getcurrentIndex();
		console.log("currentIndex in recoverSecretKey: ", currentIndex);
		if (currentIndex === null) {
			console.error("[recoverSecretKey] no current index found");
			setAccountExists(false);
			return;
		}

		const masterSecretKey = await getSecretKey(currentIndex);

		setMasterSecretKey(masterSecretKey);
	};

	return {
		encKeyType,
		setEncKeyType,

		accountExists,
		kernelAccount,
		accountStorage,
		transactionService,
		createAccount,
		importAccount,
		removeAccount,
		switchAccount,
		recoverSecretKey,
		createSecretKey,

		// useManualSecretKey
		passwordReady,
		password,
		confirmPassword,
		mnemonic,
		handlePasswordChange,
		checkMnemonicExistsForPassword,
		checIskEncryptedMnemonicStored,

		// useWebAuthn
		createWebAuthn,
		recoverWebAuthn,
	};
};

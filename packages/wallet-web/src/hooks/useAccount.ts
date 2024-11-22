import { useEffect, useRef, useState } from "react";
import { Fr } from "@aztec/aztec.js";
import { useWeb3AuthHook } from "./useWeb3AuthHook";
import {
	AccountStorage,
	WebAuthnService,
	ENC_KEY_TYPE,
	SIGN_KEY_TYPE,
	KernelAccountWalletWithKey,
	deployAndGetKernelAccountWallet,
	getKernelAccountWalletWithKey,
	TransactionService,
} from "src/backend";
import { deployTestAccounts, getWebAuthnModule } from "src/utils";
import { useConfigContext } from "src/contexts";

// TODO: load asset hook from context and load assets/balances
// every time account is created/switched/removed

// TODO: rm web3uathn keys from acc contract constructor
// which makes unnecessary to pass it every time recoverying kernel acc instance

export const useAccount = () => {
	const { pxe } = useConfigContext();

	const [masterSecretKey, setMasterSecretKey] = useState<Fr | undefined>(
		undefined
	);
	const [kernelAccount, setAccount] = useState<
		KernelAccountWalletWithKey | undefined
	>();
	const [webAuthnService, setWebAuthnService] =
		useState<WebAuthnService | null>(null);

	const [transactionService, setTransactionService] =
		useState<TransactionService | null>(null);

	// Create a single instance of AccountStorage using useRef
	const accountStorageRef = useRef<AccountStorage>(new AccountStorage());
	const accountStorage = accountStorageRef.current;

	const [encKeyType, setEncKeyType] = useState<ENC_KEY_TYPE | null>(null);
	const { isWeb3AuthReady, getWeb3AuthSecretKey } = useWeb3AuthHook(
		kernelAccount ? true : false,
		encKeyType
	);
	const [accountExists, setAccountExists] = useState<boolean>(true);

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
		const initiWebAuthnService = async () => {
			if (webAuthnService || !accountStorage || !pxe) return;
			console.log("initializeWebAuthnService...");
			try {
				const webAuthnModule = await getWebAuthnModule(pxe, true);
				if (!webAuthnModule) {
					console.error("webAuthnModule not found");
					return;
				}

				const service = new WebAuthnService(webAuthnModule, accountStorage);
				setWebAuthnService(service);
				console.log("WebAuthnService initialized.");
			} catch (error) {
				console.error("Failed to initialize WebAuthnService:", error);
			}
		};

		const initializeAccountTransactionService = () => {
			if (!accountStorage) return;
			const _accountTransactionService = new TransactionService(accountStorage);
			setTransactionService(_accountTransactionService);
		};

		initiWebAuthnService();
		initializeAccountTransactionService();
	}, [accountStorage, kernelAccount, masterSecretKey, webAuthnService, pxe]);

	const initAccount = async () => {
		console.log("initAccount...");
		if (kernelAccount) return;

		console.log("masterSecretKey: ", masterSecretKey?.toString());

		if (masterSecretKey) {
			console.log("loading kernelAccount storage...");
			if (accountStorage.getTotalAccountLen() !== 0) {
				console.log("loading kernelAccount...");
				const kernelAccount = await getAccountContract(masterSecretKey);
				console.log("kernelAccount: ", kernelAccount?.getAddress().toString());
				setAccount(kernelAccount);
			}
		} else {
			recoverSecretKey();
		}
	};

	// call initAccount when accountStorage, masterSecretKey, or isWeb3AuthReady changes
	useEffect(() => {
		if (accountStorage) {
			initAccount();
		}
	}, [accountStorage, masterSecretKey, isWeb3AuthReady]);

	// keep calling initAccount when kernelAccount is undefined and accountExists is true
	useEffect(() => {
		if (kernelAccount === undefined && accountExists) {
			const intervalId = setInterval(() => {
				const checkAndInitAccount = async () => {
					if (kernelAccount === undefined && accountExists && accountStorage) {
						console.log("Attempting to initialize account...");
						await initAccount();
					}
				};
				checkAndInitAccount();
			}, 5000);

			return () => clearInterval(intervalId);
		}
	}, [
		kernelAccount,
		accountExists,
		accountStorage,
		masterSecretKey,
		isWeb3AuthReady,
	]);

	//// External functions ////

	// TODO: should allow for using dif	f web3auth cred for new accs
	const createAccount = async (name: string, manualSecretKey?: string) => {
		console.log("createAccount...");
		const latestIndex = accountStorage.getTotalAccountLen();
		console.log("latestIndex in createAccount: ", latestIndex);

		if (latestIndex === null) {
			console.error("latestIndex not found");
			return;
		}

		let masterSecretKey;

		if (manualSecretKey) {
			masterSecretKey = Fr.fromString(manualSecretKey);
		} else if (!manualSecretKey && isWeb3AuthReady) {
			masterSecretKey = await getWeb3AuthSecretKey(latestIndex);
		} else {
			console.error("No master secret key found");
			return;
		}

		console.log(
			"masterSecretKey in createAccount: ",
			masterSecretKey?.toString()
		);

		if (!masterSecretKey) {
			console.error("masterSecretKey not found");
			return;
		}

		if (!pxe) {
			console.error("pxe not found");
			return;
		}

		let _webAuthnService;
		if (!webAuthnService) {
			const webAuthnModule = await getWebAuthnModule(pxe, false);
			if (!webAuthnModule) {
				console.error("webAuthnModule not found");
				return;
			}
			_webAuthnService = new WebAuthnService(webAuthnModule, accountStorage);
			setWebAuthnService(_webAuthnService);
		} else {
			_webAuthnService = webAuthnService;
		}

		console.log("createAccountContract...");
		const webAuthnAuthenticator =
			await _webAuthnService.createWebAuthnAuthenticator();

		console.log(
			"webAuthnAuthenticator in createAccount: ",
			webAuthnAuthenticator?.getAddress().toString()
		);

		if (!webAuthnAuthenticator) {
			console.error("Failed to create WebAuthn authenticator");
			return;
		}

		// TODO: try catch?
		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			masterSecretKey,
			webAuthnAuthenticator,
			0 // TODO: use secret key as salt?
		);

		console.log("7");
		console.log(
			"kernelAccount in createAccount: ",
			kernelAccount?.getAddress().toString()
		);

		if (kernelAccount) {
			accountStorage.addAccount({
				name,
				address: kernelAccount.getCompleteAddress().toString(),
				encKeyConfig: {
					type: manualSecretKey ? ENC_KEY_TYPE.MANUAL : ENC_KEY_TYPE.WEB3AUTH,
					manualKey: manualSecretKey || "",
					web3authKey: masterSecretKey.toString(),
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

			setMasterSecretKey(masterSecretKey);
			setAccount(kernelAccount);
			accountStorage.setCurrentIndex(latestIndex);
		}
	};

	const removeAccount = async () => {
		console.log("removeAccount...");
		// if (!web3Auth) throw new Error("Web3Auth not initialized");

		// await web3Auth.logout();
		setAccount(undefined);

		// TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
	};

	const switchAccount = async (
		_index: number
	): Promise<KernelAccountWalletWithKey | undefined> => {
		console.log("switchAccount...");

		const currentIndex = accountStorage.getcurrentIndex();
		console.log("currentIndex in switchAccount: ", currentIndex);

		if (currentIndex === _index) {
			return kernelAccount ? kernelAccount : undefined;
		}

		// this change should come first. otherwise, the secret key will be different in the following processes
		accountStorage.setCurrentIndex(_index);

		const masterSecretKey = accountStorage.getSecretKey();
		console.log(
			"masterSecretKey in switchAccount: ",
			masterSecretKey?.toString()
		);

		if (!masterSecretKey) return;

		const newAccount = await getAccountContract(masterSecretKey);
		console.log(
			"newAccount in switchAccount: ",
			newAccount?.getAddress().toString()
		);
		console.log("newAccount in switchAccount: ", newAccount);

		setAccount(newAccount);
	};

	//// Internal functions ////

	// Set master secret key and update kernelAccount storage
	// Actual recovery happens in the initAccount function in the useEffect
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

		const account = accountStorage.getAccount(currentIndex);
		console.log("account in recoverSecretKey: ", account);
		if (!account) {
			console.error("[recoverSecretKey] no account found");
			return;
		}

		let masterSecretKey;
		if (account.encKeyConfig.type === ENC_KEY_TYPE.WEB3AUTH) {
			console.log("1");
			console.log("isWeb3AuthReady in recoverSecretKey: ", isWeb3AuthReady);
			if (isWeb3AuthReady) {
				masterSecretKey = await getWeb3AuthSecretKey(currentIndex);
			} else {
				setEncKeyType(ENC_KEY_TYPE.WEB3AUTH);
			}
			console.log("3");
		} else if (account.encKeyConfig.type === ENC_KEY_TYPE.MANUAL) {
			masterSecretKey = Fr.fromString(account.encKeyConfig.manualKey);
		} else {
			console.error("invalid encKeyType");
			return;
		}

		setMasterSecretKey(masterSecretKey);
	};

	const getAccountContract = async (secretKey: Fr) => {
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
		if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.WEB_AUTHN) {
			if (!webAuthnService) return;
			authenticator = await webAuthnService.getWebAuthnAuthenticator();
		} else if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.MULTISIG) {
			// NOT SUPPORTED YET
		}

		if (!authenticator) throw new Error("Invalid account type");

		const kernelAccount = await getKernelAccountWalletWithKey(
			pxe,
			secretKey,
			authenticator,
			0
		);

		return kernelAccount;
	};

	return {
		accountExists,
		kernelAccount,
		accountStorage,
		transactionService,
		createAccount,
		removeAccount,
		switchAccount,
		recoverSecretKey,
	};
};

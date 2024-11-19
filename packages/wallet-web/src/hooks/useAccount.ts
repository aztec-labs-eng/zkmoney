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
	TransactionService,
} from "src/backend";
import { deployTestAccounts, getWebAuthnModule } from "src/utils";
import { usePXE } from "./usePXE";

export const useAccount = () => {
	const { pxe } = usePXE();
	const web3Auth = useWeb3Auth();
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

	useEffect(() => {
		console.log("useEffect in useAccount...");

		const initAccount = async () => {
			if (kernelAccount) return;

			// kernelAccount exists
			console.log("provider and isConnected true...");

			console.log("masterSecretKey: ", masterSecretKey?.toString());

			if (masterSecretKey) {
				console.log("loading kernelAccount storage...");
				if (accountStorage.getTotalAccountLen() !== 0) {
					console.log("loading kernelAccount...");
					const kernelAccount = await getAccountContract(masterSecretKey);
					console.log(
						"kernelAccount: ",
						kernelAccount?.getAddress().toString()
					);
					setAccount(kernelAccount);
				}
			} else {
				recoverSecretKey();
			}
		};

		initAccount();
	}, [web3Auth.isConnected, masterSecretKey, webAuthnService, accountStorage]);

	//// External functions ////

	// TODO: should allow for using dif	f web3auth cred for new accs
	const createAccount = async (name: string, manualSecretKey?: string) => {
		console.log("createAccount...");
		const latestIndex = accountStorage.getTotalAccountLen();
		console.log("latestIndex in createAccount: ", latestIndex);
		const masterSecretKey = manualSecretKey
			? Fr.fromString(manualSecretKey)
			: await getWeb3AuthSecretKey(latestIndex);

		console.log(
			"masterSecretKey in createAccount: ",
			masterSecretKey?.toString()
		);
		if (!pxe) {
			console.error("pxe not found");
			return;
		}
		console.log("1");

		if (latestIndex === null) {
			console.error("latestIndex not found");
			return;
		}

		console.log("2");
		if (!masterSecretKey) {
			console.error("masterSecretKey not found");
			return;
		}
		console.log("3");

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

		console.log("4");

		console.log("createAccountContract...");
		const webAuthnAuthenticator =
			await _webAuthnService.createWebAuthnAuthenticator();

		console.log("5");
		console.log(
			"webAuthnAuthenticator in createAccount: ",
			webAuthnAuthenticator?.getAddress().toString()
		);

		if (!webAuthnAuthenticator) {
			console.error("Failed to create WebAuthn authenticator");
			return;
		}

		console.log("6");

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

	const getWeb3AuthSecretKey = async (index: number) => {
		console.log("getWeb3AuthSecretKey...");
		if (!web3Auth.web3Auth) throw new Error("Web3Auth not initialized");

		let _provider = web3Auth.provider;
		if (!_provider) {
			_provider = await web3Auth.connect();
		}

		console.log("provider in getWeb3AuthSecretKey: ", _provider);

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
			if (!web3Auth.isConnected) {
				await web3Auth.connect();
				return;
			}
			console.log("2");
			masterSecretKey = await getWeb3AuthSecretKey(currentIndex);
			console.log("3");
		} else if (account.encKeyConfig.type === ENC_KEY_TYPE.MANUAL) {
			masterSecretKey = Fr.fromString(account.encKeyConfig.manualKey);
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

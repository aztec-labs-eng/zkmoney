import { useEffect, useRef, useState } from "react";
import { AztecAddress, CompleteAddress, Fr } from "@aztec/aztec.js";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";
import {
	AccountStorage,
	WebAuthnService,
	AccountTokenService,
	TokenService,
	ENC_KEY_TYPE,
	SIGN_KEY_TYPE,
	KernelAccountWalletWithKey,
	deployAndGetKernelAccountWallet,
	getKernelAccountWalletWithKey,
	deriveMasterSecretKey,
} from "src/backend";
import { pxe, getWebAuthnModule } from "src/utils";
import {
	MultiSigService,
	MultiSigStorage,
} from "src/backend/services/MultiSigService";
import { getMultisigModule } from "src/utils/multisigModule";

export const useAccount = () => {
	const web3Auth = useWeb3Auth();
	const [masterSecretKey, setMasterSecretKey] = useState<Fr | undefined>(
		undefined
	);
	const [kernelAccount, setAccount] = useState<
		KernelAccountWalletWithKey | undefined
	>();
	const [webAuthnService, setWebAuthnService] =
		useState<WebAuthnService | null>(null);

	const [tokenService, setTokenService] = useState<TokenService | null>(null);
	const [accountTokenService, setAccountTokenService] =
		useState<AccountTokenService | null>(null);
	const [multisigService, setMultisigService] =
		useState<MultiSigService | null>(null);

	// Create a single instance of AccountStorage using useRef
	const accountStorageRef = useRef<AccountStorage>(new AccountStorage());
	const accountStorage = accountStorageRef.current;

	const [accountExists, setAccountExists] = useState<boolean>(true);
	const [web3AuthDown, setWeb3AuthDown] = useState<boolean>(false);

	console.log("masterSecretKey in useAccount: ", masterSecretKey?.toString());
	console.log(
		"kernelAccount in useAccount: ",
		kernelAccount?.getAddress().toString()
	);

	useEffect(() => {
		const initiWebAuthnService = async () => {
			if (webAuthnService) return;
			console.log("initializeWebAuthnService...");
			try {
				const service = new WebAuthnService(
					await getWebAuthnModule(),
					accountStorage
				);
				setWebAuthnService(service);
				console.log("WebAuthnService initialized.");
			} catch (error) {
				console.error("Failed to initialize WebAuthnService:", error);
			}
		};

		const initializeMultisigService = async () => {
			if (!accountStorage) return;
			const multisigStorage = new MultiSigStorage();
			const _multisigService = new MultiSigService(
				multisigStorage,
				await getMultisigModule(),
				accountStorage
			);
			setMultisigService(_multisigService);
		};

		const initializeTokenService = () => {
			if (!kernelAccount || tokenService) return;
			const _tokenService = new TokenService(pxe, kernelAccount);
			setTokenService(_tokenService);
		};

		const initializeAccountTokenService = () => {
			if (!kernelAccount || !tokenService || accountTokenService) return;
			const _accountTokenService = new AccountTokenService(
				accountStorage,
				tokenService
			);
			setAccountTokenService(_accountTokenService);
		};

		initiWebAuthnService();
		initializeTokenService();
		initializeAccountTokenService();
		initializeMultisigService();
	}, [accountStorage, kernelAccount, tokenService, accountTokenService]);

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
	}, [web3Auth, masterSecretKey, webAuthnService, accountStorage]);

	//// External functions ////

	// TODO: should allow for using dif	f web3auth cred for new accs
	const createAccount = async (name: string, manualSecretKey?: string) => {
		console.log("createAccount...");
		const latestIndex = accountStorage.getTotalAccountLen();
		const masterSecretKey = manualSecretKey
			? Fr.fromString(manualSecretKey)
			: await getWeb3AuthSecretKey(latestIndex);

		if (!webAuthnService) {
			console.error("webAuthnService not found");
			return;
		}

		console.log("createAccountContract...");
		const webAuthnAuthenticator =
			await webAuthnService.createWebAuthnAuthenticator();

		if (!webAuthnAuthenticator) {
			console.error("Failed to create WebAuthn authenticator");
			return;
		}

		// TODO: try catch?
		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			masterSecretKey,
			webAuthnAuthenticator,
			0
		);

		console.log(
			"kernelAccount in createAccount: ",
			kernelAccount?.getAddress().toString()
		);

		if (kernelAccount) {
			accountStorage.addAccount({
				name: name,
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

	const createMultisigAccount = async (
		name: string,
		owners: { address: string; weight: number }[],
		threshold: number,
		manualKey?: string
	) => {
		const latestIndex = accountStorage.getTotalAccountLen();
		const masterSecretKey = manualKey
			? Fr.fromString(manualKey)
			: await getWeb3AuthSecretKey(latestIndex);

		if (!multisigService) {
			console.error("multisigService not found");
			return;
		}

		const multisigAuthenticator =
			await multisigService.createMultisigAuthenticator(
				owners,
				threshold,
				masterSecretKey
			);

		if (!multisigAuthenticator) {
			console.error("Failed to create multisig authenticator");
			return;
		}

		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			masterSecretKey,
			multisigAuthenticator,
			0
		);

		multisigAuthenticator.initialize(kernelAccount.getAddress());

		console.log(
			"kernelAccount in createMultisigAccount: ",
			kernelAccount?.getAddress().toString()
		);

		if (kernelAccount) {
			accountStorage.addAccount({
				name: name,
				address: kernelAccount.getCompleteAddress().toString(),
				encKeyConfig: {
					type: manualKey ? ENC_KEY_TYPE.MANUAL : ENC_KEY_TYPE.WEB3AUTH,
					manualKey: manualKey || "",
					web3authKey: manualKey ? "" : masterSecretKey.toString(),
				},
				signKeyConfig: {
					type: SIGN_KEY_TYPE.MULTISIG,
					webauthnData: {
						userId: "",
						credentialId: "",
						pubkey: "",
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
			multisigService
				.getMultisigStorage()
				.registerMultisig(kernelAccount.getAddress(), threshold, owners);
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

		const currentIndex = accountStorage.getcurrentIndex();
		console.log("currentIndex in recoverSecretKey: ", currentIndex);
		if (currentIndex === null) {
			console.error("[recoverSecretKey] no current index found");
			setAccountExists(false);
			return;
		}

		const account = accountStorage.getAccount(currentIndex);
		if (!account) {
			console.error("[recoverSecretKey] no account found");
			return;
		}

		if (account.encKeyConfig.type === ENC_KEY_TYPE.WEB3AUTH) {
			if (web3Auth.provider && web3Auth.isConnected) {
				const masterSecretKey = await getWeb3AuthSecretKey(currentIndex);
				setMasterSecretKey(masterSecretKey);
			} else {
				// TODO: invoke modal to say "web3auth disconnected. recconenct again"
				// await web3Auth.connect();
				// await web3Auth.authenticateUser();

				try {
					await web3Auth.web3Auth?.connect();
					setWeb3AuthDown(false);
				} catch (error) {
					setWeb3AuthDown(true);
					console.error("error in recoverSecretKey: ", error);
					console.log("web3Auth status: ", web3Auth.web3Auth?.status);
				}
			}
		} else if (account.encKeyConfig.type === ENC_KEY_TYPE.MANUAL) {
			setMasterSecretKey(Fr.fromString(account.encKeyConfig.manualKey));
		}
	};

	const getAccountContract = async (secretKey: Fr) => {
		const currentAccount = accountStorage.getCurrentAccount();
		if (!currentAccount) return;

		let authenticator;
		if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.WEB_AUTHN) {
			if (!webAuthnService) return;
			authenticator = await webAuthnService.getWebAuthnAuthenticator();
		} else if (currentAccount.signKeyConfig.type === SIGN_KEY_TYPE.MULTISIG) {
			if (!multisigService) return;
			authenticator = await multisigService.getMultisigAuthenticator();
			if (!authenticator) return;
			authenticator.initialize(
				CompleteAddress.fromString(currentAccount.address).address
			);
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
		web3Auth,
		kernelAccount,
		tokenService,
		accountStorage,
		accountTokenService,
		multisigService,
		web3AuthDown,
		createAccount,
		createMultisigAccount,
		removeAccount,
		switchAccount,
		recoverSecretKey,
	};
};

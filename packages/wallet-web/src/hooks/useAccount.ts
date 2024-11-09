import { useEffect, useRef, useState } from "react";
import { Fr } from "@aztec/aztec.js";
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

export const useAccount = () => {
	const { web3Auth, provider, isConnected } = useWeb3Auth();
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

	// Create a single instance of AccountStorage using useRef
	const accountStorageRef = useRef<AccountStorage>(new AccountStorage());
	const accountStorage = accountStorageRef.current;

	console.log("isConnected: ", isConnected);
	console.log("provider: ", provider);
	console.log("web3Auth: ", web3Auth);
	console.log("provider: ", provider);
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
	}, [accountStorage, kernelAccount, tokenService, accountTokenService]);

	useEffect(() => {
		console.log("useEffect in useAccount...");

		const initAccount = async () => {
			if (kernelAccount) return;
			if (!webAuthnService) return;

			// kernelAccount exists
			if (provider && isConnected) {
				console.log("provider and isConnected true...");

				console.log("masterSecretKey: ", masterSecretKey?.toString());

				if (masterSecretKey) {
					console.log("loading kernelAccount storage...");
					if (accountStorage.getTotalAccountLen() !== 0) {
						console.log("loading kernelAccount...");
						const kernelAccount = await getAccountContract(
							accountStorage,
							masterSecretKey
						);
						console.log(
							"kernelAccount: ",
							kernelAccount?.getAddress().toString()
						);
						setAccount(kernelAccount);
					}
				} else {
					recoverAccount();
				}
			}
		};

		initAccount();
	}, [provider, masterSecretKey, isConnected, webAuthnService, accountStorage]);

	//// External functions ////

	// TODO: should allow for using diff web3auth cred for new accs
	const createAccount = async () => {
		console.log("createAccount...");
		const latestIndex = accountStorage.getTotalAccountLen();
		const masterSecretKey = await getMasterSecretKey(latestIndex);

		if (!webAuthnService) return;

		console.log("createAccountContract...");
		const webAuthnAuthenticator =
			await webAuthnService.createWebAuthnAuthenticator();

		if (!webAuthnAuthenticator)
			throw new Error("Failed to create WebAuthn authenticator");

		const kernelAccount = await deployAndGetKernelAccountWallet(
			pxe,
			masterSecretKey,
			webAuthnAuthenticator,
			0
		);

		accountStorage.addAccount({
			address: kernelAccount.getCompleteAddress().toString(),
			encKeyConfig: {
				type: ENC_KEY_TYPE.WEB3AUTH,
				manualKey: "",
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
		});

		console.log("kernelAccount: ", kernelAccount?.getAddress().toString());

		if (kernelAccount) {
			setMasterSecretKey(masterSecretKey);
			setAccount(kernelAccount);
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
		setAccount(undefined);

		// TODO: REMOVE ACCOUNT FROM ACCOUNT STORAGE
	};

	const switchAccount = async (
		_index: number
	): Promise<KernelAccountWalletWithKey | undefined> => {
		console.log("switchAccount...");

		const currentIndex = accountStorage.getcurrentIndex();

		if (currentIndex === _index) {
			return kernelAccount ? kernelAccount : undefined;
		}

		accountStorage.setCurrentIndex(_index);
		const newAccount = await getAccountContract(accountStorage);
		console.log(
			"newAccount in switchAccount: ",
			newAccount?.getAddress().toString()
		);
		setAccount(newAccount);
	};

	//// Internal functions ////

	// Set master secret key and update kernelAccount storage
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
		if (!webAuthnService) return;
		const webAuthnAuthenticator =
			await webAuthnService.getWebAuthnAuthenticator();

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

	return {
		kernelAccount,
		tokenService,
		accountTokenService,
		createAccount,
		removeAccount,
		switchAccount,
	};
};

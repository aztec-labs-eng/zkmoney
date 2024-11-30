import { useEffect, useState } from "react";
import {
	AccountStorage,
	ENC_KEY_TYPE,
	createMnemonic,
	createSecretKeyFromMnemonic,
} from "src/backend";
import { KeyStorage } from "src/backend/services/KeyStorage";

export const useManualKey = (
	accountStorage: AccountStorage,
	encKeyType: ENC_KEY_TYPE | undefined
) => {
	const isEncKeyTypeManual = encKeyType === ENC_KEY_TYPE.MANUAL;
	const [password, setPassword] = useState<string>("");
	const [confirmPassword, setConfirmPassword] = useState<string>("");
	const [passwordReady, setPasswordReady] = useState<boolean>(false);
	const [mnemonic, setMnemonic] = useState<string>("");

	const [keyStorage, setKeyStorage] = useState<KeyStorage | null>(null);

	const resetPasswordsAndMnemonic = () => {
		//setPassword("");
		setConfirmPassword("");
		setMnemonic("");
	};

	useEffect(() => {
		const initKeyStorage = async () => {
			if (keyStorage || !accountStorage) return;
			console.log("initializeKeyStorage...");
			try {
				const keyStorage = new KeyStorage(accountStorage);

				setKeyStorage(keyStorage);
				console.log("KeyStorage initialized.");
			} catch (error) {
				console.error("Failed to initialize KeyStorage:", error);
			}
		};

		initKeyStorage();
	}, [keyStorage, accountStorage]);

	useEffect(() => {
		if (isEncKeyTypeManual && password) {
			// TODO: should also check if password is valid...?
			setPasswordReady(true);
		} else {
			setPasswordReady(false);
		}
	}, [isEncKeyTypeManual, password]);

	const handlePasswordChange = (
		password: string,
		isConfirmPassword: boolean
	) => {
		console.log("password: ", password);
		if (isConfirmPassword) {
			setConfirmPassword(password);
		} else {
			setPassword(password);
		}
	};

	// get seret key from localstorage for current account
	const getManualSecretKey = async () => {
		console.log("getManualSecretKey...");
		if (!keyStorage) return;

		console.log("password in getManualSecretKey: ", password);
		if (!password) return;
		console.log("password is not empty");
		const secretKey = await keyStorage.getCurrentSecretKey(password);
		if (!secretKey) throw new Error("No secretKey found");

		return secretKey;
	};

	// create secret key from password for given index
	const createManualSecretKey = async (latestIndex: number) => {
		console.log("createManualSecretKey...");
		if (!keyStorage) return;

		console.log("password in createManualSecretKey: ", password);
		if (!password) return;

		// return secret key if exists
		try {
			const secretKey = await keyStorage.getSecretKeyWithIndex(
				password,
				latestIndex
			);
			console.log("secretKey in createManualSecretKey: ", secretKey);
			if (secretKey) {
				return secretKey;
			}

			// create new secret key from mnemonic if not exists
		} catch (error) {
			console.error("Failed to get secret key with index:", error);
			const mnemonic = await createMnemonic();
			setMnemonic(mnemonic);
			return await createSecretKeyFromMnemonic(mnemonic, latestIndex);
		}
	};

	const storeMnemonic = async (_mnemonic?: string) => {
		console.log("storeMnemonic...");
		if (!keyStorage) return;
		if (!password) return;
		if (!isEncKeyTypeManual) return;

		console.log("mnemonic in storeMnemonic: ", mnemonic);

		if (!_mnemonic) {
			_mnemonic = mnemonic;
		}

		console.log("_mnemonic in storeMnemonic: ", _mnemonic);

		await keyStorage.encryptMnemonicAndStore(password, _mnemonic);
	};

	const checkMnemonicExistsForPassword = async () => {
		if (!keyStorage) return;
		if (!password) return false;
		try {
			await keyStorage.getMnemonic(password);
		} catch (error) {
			return false;
		}
		return true;
	};

	const checIskEncryptedMnemonicStored = async () => {
		console.log("checIskEncryptedMnemonicStored...");
		console.log("keyStorage: ", keyStorage);
		if (!keyStorage) return false;
		console.log("keyStorage is not null");
		return await keyStorage.isEncryptedDataStored();
	};

	return {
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
		resetPasswordsAndMnemonic,
	};
};

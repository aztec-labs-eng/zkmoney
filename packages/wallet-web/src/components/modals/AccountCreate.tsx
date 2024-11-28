"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Loader2, Eye, EyeOff, PartyPopper } from "lucide-react";
import { ENC_KEY_TYPE, SIGN_KEY_TYPE, validateSeedPhrase } from "src/backend";
import { useAccountContext } from "src/contexts";

const SIGN_KEY_TYPES = [{ id: SIGN_KEY_TYPE.WEB_AUTHN, name: "Passkey" }];
const ENC_KEY_TYPES = [ENC_KEY_TYPE.WEB3AUTH, ENC_KEY_TYPE.MANUAL];

// TODO: forgot password flow...!

export function AccountCreate({
	opened,
	onClose,
}: {
	opened: boolean;
	onClose: () => void;
}) {
	const {
		// useAccount
		accountStorage,
		createAccount,
		importAccount,
		encKeyType,
		setEncKeyType,
		createSecretKey,

		// useManualKey
		password,
		confirmPassword,
		mnemonic,
		checkMnemonicExistsForPassword,
		checIskEncryptedMnemonicStored,
		handlePasswordChange,

		// useWebAuthn
		createWebAuthn,
		recoverWebAuthn,
	} = useAccountContext();

	const [step, setStep] = useState(1);
	const [selectedSigningKeyType, setSelectedSigningKeyType] = useState<
		number | null
	>(0);

	const [showPassword, setShowPassword] = useState(false);
	const [showSeedPhrase, setShowSeedPhrase] = useState(false);
	const [confirmationWords, setConfirmationWords] = useState<string[]>(
		Array(12).fill("")
	);

	console.log("confirmationWords in AccountCreate: ", confirmationWords);

	const [error, setError] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const [accountCreated, setAccountCreated] = useState(false);
	const [termsAccepted, setTermsAccepted] = useState(false);

	const [showRecoverAccount, setShowRecoverAccount] = useState(false);
	const [IsImportAccount, setIsImportAccount] = useState(false);

	const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

	const handlePaste = useCallback(
		(e: React.ClipboardEvent<HTMLInputElement>, index: number) => {
			e.preventDefault();
			const pastedText = e.clipboardData.getData("text");
			const words = pastedText.trim().split(/\s+/);

			const newWords = [...confirmationWords];
			words.forEach((word, i) => {
				if (index + i < 12) {
					newWords[index + i] = word;
				}
			});
			setConfirmationWords(newWords);

			// Focus on the next empty input or the last input if all are filled
			const nextEmptyIndex = newWords.findIndex(
				(word, i) => i > index && word === ""
			);
			const focusIndex = nextEmptyIndex === -1 ? 11 : nextEmptyIndex;
			inputRefs.current[focusIndex]?.focus();
		},
		[confirmationWords]
	);

	const handleChange = useCallback(
		(index: number, value: string) => {
			const newWords = [...confirmationWords];
			newWords[index] = value;
			setConfirmationWords(newWords);

			// If a word is completed, move to the next input
			if (value.includes(" ")) {
				const [firstWord, ...rest] = value.split(/\s+/);
				newWords[index] = firstWord;
				if (index < 11) {
					newWords[index + 1] = rest.join(" ");
					inputRefs.current[index + 1]?.focus();
				}
				setConfirmationWords(newWords);
			}
		},
		[confirmationWords]
	);

	useEffect(() => {
		if (!accountStorage) return;

		const totalAccounts = accountStorage.getTotalAccountLen();
		if (totalAccounts === 0) {
			setShowRecoverAccount(true);
		}
	}, [accountStorage, step]);

	console.log("mnemonic in AccountCreate: ", mnemonic);

	useEffect(() => {
		let timer: NodeJS.Timeout;
		if (accountCreated) {
			timer = setTimeout(() => {
				handleClose();
			}, 10000);
		}
		return () => clearTimeout(timer);
	}, [accountCreated]);

	const validatePassword = () => {
		if (password.length < 8) {
			setError("Password must be at least 8 characters");
			return false;
		}
		if (password !== confirmPassword) {
			setError("Passwords do not match");
			return false;
		}
		return true;
	};

	const randomIndices = useMemo(() => {
		const indices: number[] = [];
		while (indices.length < 3) {
			const index = Math.floor(Math.random() * 12);
			if (!indices.includes(index)) {
				indices.push(index);
			}
		}
		return indices.sort((a, b) => a - b);
	}, [mnemonic]);

	const validateMnemonicConfirmation = () => {
		const mnemonicArray = mnemonic.split(" ");
		return randomIndices.every(
			(index) =>
				mnemonicArray[index].toLowerCase() ===
				confirmationWords[index].toLowerCase()
		);
	};

	console.log("step in AccountCreate: ", step);
	const handleNext = async () => {
		console.log("handleNext...");
		setError(null);

		if (step === 1) {
			console.log("step 1");
			console.log("encKeyType: ", encKeyType);
			console.log("password: ", password);

			if (encKeyType === ENC_KEY_TYPE.MANUAL) {
				if (IsImportAccount) {
					setStep(2);
					return;
				}

				console.log("manual");
				console.log("password: ", password);
				if (password) {
					await createSecretKey(true);
					setStep(5);
				} else {
					const encryptedMnemonicExists =
						await checIskEncryptedMnemonicStored();

					console.log("encryptedMnemonicExists: ", encryptedMnemonicExists);
					if (encryptedMnemonicExists) {
						setStep(6);
					} else {
						setStep(2);
					}
				}
			} else {
				console.log("web3auth");
				await createSecretKey(false);
				setStep(5);
			}
		} else if (step === 2) {
			if (!validatePassword()) return;
			if (!termsAccepted) {
				setError("Please accept the terms and conditions");
				return;
			}

			if (IsImportAccount) {
				setStep(4);
				return;
			} else {
				await createSecretKey(true);
				setStep(3);
			}
		} else if (step === 3) {
			setStep(4);
		} else if (step === 4) {
			if (IsImportAccount) {
				const isValid = validateSeedPhrase(confirmationWords);
				console.log("isValid: ", isValid);
				if (!isValid) setError("Invalid seed phrase");
			}

			if (!IsImportAccount && !validateMnemonicConfirmation()) {
				setError("Incorrect seed phrase confirmation");
				return;
			}

			setStep(5);
		} else if (step === 5) {
			console.log("selectedSigningKeyType: ", selectedSigningKeyType);
			// Previously Step 1
			if (selectedSigningKeyType !== null) {
				if (selectedSigningKeyType === SIGN_KEY_TYPE.WEB_AUTHN) {
					setIsLoading(true);
					try {
						if (IsImportAccount) {
							await recoverWebAuthn();
						} else {
							await createWebAuthn();
						}
						setStep(7);
					} catch (err) {
						setError("Failed to create new Passkey");
					} finally {
						setIsLoading(false);
					}
				}
			}
		} else if (step === 6) {
			if (!password) {
				setError("Please enter your password");
				return;
			}
			if (!(await checkMnemonicExistsForPassword())) return;
			setStep(5);
			await createSecretKey(true);
		} else if (step === 7) {
			if (IsImportAccount) {
				await handleAccountRecover();
			} else {
				await handleAccountCreate();
			}
		}
	};

	const handleAccountCreate = async () => {
		setError(null);
		setIsLoading(true);

		const index = accountStorage.getTotalAccountLen();

		let label = "Account 1";
		if (index !== null) {
			label = "Account " + (index + 1);
		}

		try {
			await createAccount(label);
			setAccountCreated(true);
		} catch (err) {
			setError("Failed to create account. Please try again.");
		} finally {
			setIsLoading(false);
		}
	};

	const handleAccountRecover = async () => {
		setError(null);
		setIsLoading(true);

		try {
			const label = "Account 1";
			// await createAccount("Account 1");
			if (encKeyType === ENC_KEY_TYPE.MANUAL) {
				await importAccount(label, confirmationWords);
			} else {
				await importAccount(label);
			}
			setAccountCreated(true);
		} catch (err) {
			setError("Failed to create account. Please try again.");
		} finally {
			setIsLoading(false);
		}
	};

	const handleClose = () => {
		setStep(1);
		setAccountCreated(false);
		onClose();
	};

	if (!opened) return null;

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
			<div className="w-full max-w-[600px] rounded-lg bg-gray-900 p-6 text-white shadow-xl">
				<div className="mb-10 flex items-center justify-between">
					<h2 className="text-2xl font-bold">
						{IsImportAccount
							? accountCreated
								? "Account Imported"
								: "Import Account"
							: accountCreated
							? "Account Created"
							: "Create Account"}
					</h2>
					<button
						onClick={handleClose}
						className="text-gray-400 hover:text-gray-200 focus:outline-none"
					>
						<svg
							className="h-6 w-6"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
						>
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								strokeWidth={2}
								d="M6 18L18 6M6 6l12 12"
							/>
						</svg>
					</button>
				</div>

				{accountCreated ? (
					<div className="flex flex-col items-center space-y-4 text-center">
						<PartyPopper className="h-12 w-12 text-blue-500" />
						<h3 className="text-xl font-bold">
							{IsImportAccount
								? "Wallet Import Successful"
								: "Wallet Creation Successful"}
						</h3>
						<p className="text-gray-400">
							{IsImportAccount
								? "You've successfully imported your account!"
								: encKeyType === ENC_KEY_TYPE.MANUAL
								? "You've successfully created your account. Keep your Secret Recovery Phrase safe and secret -- it's your responsibility!"
								: "You've successfully created your account. Always make sure you use the same social account to sign in for this account."}
						</p>
						<button
							onClick={handleClose}
							className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900"
						>
							Got it
						</button>
					</div>
				) : (
					<>
						{step === 1 && (
							<div className="space-y-4">
								<h3 className="text-xl font-bold">Select Secret Key Type</h3>
								{ENC_KEY_TYPES.map((type) => (
									<label
										key={type}
										className={`flex cursor-pointer items-center space-x-3 rounded-lg border p-3 transition-colors duration-200 ${
											encKeyType === type
												? "border-blue-500 bg-blue-500/10"
												: "border-gray-700 hover:bg-gray-800"
										}`}
									>
										<input
											type="radio"
											checked={encKeyType === type}
											onChange={() => setEncKeyType(type)}
											className="h-5 w-5 text-blue-600"
										/>
										<span>
											{type === ENC_KEY_TYPE.WEB3AUTH
												? "Web3Auth"
												: "Seed Phrase"}
										</span>
									</label>
								))}
								<p className="text-sm text-gray-400">
									{encKeyType === ENC_KEY_TYPE.WEB3AUTH
										? "Use your social account to derive a secret key through Web3Auth. No need to manually store the key."
										: "Manually set up your wallet with a password and seed phrase."}
								</p>
							</div>
						)}

						{/* TODO* if password already exists, skip this and the rest too!!!! as u already have seed. */}
						{step === 2 && (
							<div className="space-y-4">
								<h3 className="text-xl font-bold">
									{IsImportAccount ? "Enter Password" : "Create Password"}
								</h3>
								<div>
									<label
										htmlFor="password"
										className="block text-sm font-medium text-gray-300 mb-1"
									>
										{IsImportAccount
											? "Password"
											: "New Password (8 characters min)"}
									</label>
									<div className="relative">
										<input
											id="password"
											type={showPassword ? "text" : "password"}
											value={password}
											onChange={(e) =>
												handlePasswordChange(e.target.value, false)
											}
											className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
										/>
										<button
											type="button"
											onClick={() => setShowPassword(!showPassword)}
											className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-300 focus:outline-none"
										>
											{showPassword ? (
												<EyeOff className="h-4 w-4" />
											) : (
												<Eye className="h-4 w-4" />
											)}
										</button>
									</div>
								</div>
								<div>
									<label
										htmlFor="confirmPassword"
										className="block text-sm font-medium text-gray-300 mb-1"
									>
										Confirm Password
									</label>
									<input
										id="confirmPassword"
										type="password"
										value={confirmPassword}
										onChange={(e) => handlePasswordChange(e.target.value, true)}
										className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
									/>
								</div>
								<div className="flex items-start space-x-2">
									<input
										type="checkbox"
										id="terms"
										checked={termsAccepted}
										onChange={(e) => setTermsAccepted(e.target.checked)}
										className="mt-1 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
									/>
									<label htmlFor="terms" className="text-sm text-gray-300">
										I understand that this password cannot be recovered. Learn
										more
									</label>
								</div>
							</div>
						)}

						{step === 3 && (
							<div className="space-y-4">
								<h3 className="text-xl font-bold">Secret Recovery Phrase</h3>
								<p className="text-gray-400">
									Write down this 12-word Secret Recovery Phrase and save it in
									a place that you trust and only you can access.
								</p>
								<div className="space-y-2">
									<div className="rounded-lg bg-gray-800 p-4">
										{!showSeedPhrase ? (
											<div className="flex flex-col items-center space-y-4 p-8">
												<Eye className="h-8 w-8 text-gray-400" />
												<p className="text-center text-gray-400">
													Make sure nobody is looking
												</p>
												<button
													onClick={() => setShowSeedPhrase(true)}
													className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900"
												>
													Reveal Secret Recovery Phrase
												</button>
											</div>
										) : (
											<div className="grid grid-cols-3 gap-2">
												{mnemonic.split(" ").map((word, index) => (
													<div
														key={index}
														className="flex items-center space-x-2"
													>
														<span className="text-gray-400">{index + 1}.</span>
														<span className="font-mono">{word}</span>
													</div>
												))}
											</div>
										)}
									</div>
								</div>
							</div>
						)}

						{step === 4 &&
							(IsImportAccount ? (
								// <div className="space-y-4">
								// 	<h3 className="text-xl font-bold">
								// 		Enter Your Secret Recovery Phrase
								// 	</h3>
								// 	<p className="text-gray-400 text-sm">
								// 		Enter the Secret Recovery Phrase that you were given when
								// 		you created your wallet that you want to import.
								// 	</p>
								// 	<div className="grid grid-cols-3 gap-x-4 gap-y-3">
								// 		{Array.from({ length: 12 }, (_, index) => (
								// 			<div key={index} className="flex items-center space-x-2">
								// 				<span className="text-gray-400 text-xs min-w-[1.5rem]">
								// 					{index + 1}.
								// 				</span>
								// 				<input
								// 					value={confirmationWords[index]}
								// 					onChange={(e) => {
								// 						const newWords = [...confirmationWords];
								// 						newWords[index] = e.target.value;
								// 						setConfirmationWords(newWords);
								// 					}}
								// 					className="w-full h-8 px-2 py-1 text-sm bg-gray-800/50 border border-gray-700 rounded-md text-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-colors"
								// 					placeholder="word"
								// 				/>
								// 			</div>
								// 		))}
								// 	</div>
								// </div>
								<div className="space-y-4">
									<h3 className="text-xl font-bold">
										Enter Your Secret Recovery Phrase
									</h3>
									<p className="text-gray-400 text-sm">
										Enter the Secret Recovery Phrase that you were given when
										you created your wallet that you want to import. Note that
										you can only import wallets you created on the Obsidion
										Wallet app.
									</p>
									<div className="grid grid-cols-3 gap-x-4 gap-y-3">
										{Array.from({ length: 12 }, (_, index) => (
											<div key={index} className="flex items-center space-x-2">
												<span className="text-gray-400 text-xs min-w-[1.5rem]">
													{index + 1}.
												</span>
												<input
													ref={(el) => (inputRefs.current[index] = el)}
													value={confirmationWords[index]}
													onChange={(e) => handleChange(index, e.target.value)}
													onPaste={(e) => handlePaste(e, index)}
													className="w-full h-8 px-2 py-1 text-sm bg-gray-800/50 border border-gray-700 rounded-md text-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-colors"
													placeholder="word"
												/>
											</div>
										))}
									</div>
								</div>
							) : (
								<div className="space-y-4">
									<h3 className="text-xl font-bold">
										Confirm Secret Recovery Phrase
									</h3>
									<p className="text-gray-400 text-sm">
										Please enter the highlighted words from your secret recovery
										phrase to confirm you've saved it correctly.
									</p>
									<div className="grid grid-cols-3 gap-x-4 gap-y-3">
										{mnemonic.split(" ").map((word, index) => (
											<div key={index} className="flex items-center space-x-2">
												<span className="text-gray-400 text-xs min-w-[1.5rem]">
													{index + 1}.
												</span>
												{randomIndices.includes(index) ? (
													<input
														value={confirmationWords[index]}
														onChange={(e) => {
															const newWords = [...confirmationWords];
															newWords[index] = e.target.value;
															setConfirmationWords(newWords);
														}}
														className="w-full h-8 px-2 py-1 text-sm bg-gray-800/50 border border-gray-700 rounded-md text-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-colors"
														placeholder="Enter word"
													/>
												) : (
													<span className="font-mono text-sm text-gray-300 bg-gray-800/30 px-2 py-1 rounded-md min-h-[2rem] flex items-center">
														{word}
													</span>
												)}
											</div>
										))}
									</div>
								</div>
							))}

						{step === 5 && (
							<div className="space-y-4">
								<h3 className="text-xl font-bold">Select Signing Key Type</h3>
								{SIGN_KEY_TYPES.map((accountType, index) => (
									<label
										key={index}
										className={`flex cursor-pointer items-center space-x-3 rounded-lg border p-3 transition-colors duration-200 ${
											selectedSigningKeyType === accountType.id
												? "border-blue-500 bg-blue-500/10"
												: "border-gray-700 hover:bg-gray-800"
										}`}
									>
										<input
											type="radio"
											checked={selectedSigningKeyType === accountType.id}
											onChange={() => setSelectedSigningKeyType(accountType.id)}
											className="h-5 w-5 text-blue-600"
										/>
										<span>{accountType.name}</span>
									</label>
								))}
							</div>
						)}

						{step === 6 && (
							<div className="space-y-4">
								<h3 className="text-xl font-bold">Enter Password</h3>
								<div>
									<label
										htmlFor="password"
										className="block text-sm font-medium text-gray-300 mb-1"
									>
										Password
									</label>
									<div className="relative">
										<input
											id="password"
											type={showPassword ? "text" : "password"}
											value={password}
											onChange={(e) =>
												handlePasswordChange(e.target.value, false)
											}
											className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
										/>
										<button
											type="button"
											onClick={() => setShowPassword(!showPassword)}
											className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-300 focus:outline-none"
										>
											{showPassword ? (
												<EyeOff className="h-4 w-4" />
											) : (
												<Eye className="h-4 w-4" />
											)}
										</button>
									</div>
								</div>
							</div>
						)}
						{step === 7 && (
							<div className="space-y-4">
								<h3 className="text-xl font-bold">
									Confirm Account {IsImportAccount ? "Import" : "Creation"}
								</h3>
								<p className="text-gray-400">
									{IsImportAccount
										? "Both secret key and signing key are recovered. Complete the import process?"
										: "Both secret key and signing key are created. Proceed to create an account?"}
								</p>
							</div>
						)}
						{error && (
							<div className="mt-4 rounded-md bg-red-500/10 p-4 text-red-500">
								{error}
							</div>
						)}

						<div className="flex flex-col items-center justify-center mt-6">
							<button
								onClick={handleNext}
								disabled={
									isLoading || (step === 1 && selectedSigningKeyType === null)
								}
								className={`w-full px-4 py-2 rounded-md text-white font-semibold ${
									isLoading || (step === 1 && selectedSigningKeyType === null)
										? "bg-blue-600/50 cursor-not-allowed"
										: "bg-blue-600 hover:bg-blue-700"
								} focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900`}
							>
								{isLoading ? (
									<div className="flex items-center justify-center">
										<Loader2 className="mr-2 h-4 w-4 animate-spin" />
										{step === 5
											? IsImportAccount
												? "Recovering Passkey..."
												: "Creating Passkey..."
											: "Creating Account..."}
									</div>
								) : step === 7 ? (
									"Confirm"
								) : (
									"Next"
								)}
							</button>
							{step === 7 && isLoading && (
								<p className="text-sm text-gray-400 mt-2">
									Do not reload the page while creating account.
								</p>
							)}
							{step === 1 && showRecoverAccount && (
								<>
									{IsImportAccount ? (
										<p
											onClick={() => setIsImportAccount(false)}
											className="underline text-sm text-purple-400 dark:text-blue-500 mt-4 cursor-pointer"
										>
											Create new account?
										</p>
									) : (
										<p
											onClick={() => setIsImportAccount(true)}
											className="underline text-sm text-purple-400 dark:text-blue-500 mt-4 cursor-pointer"
										>
											Already have an account?{" "}
										</p>
									)}
								</>
							)}
						</div>
					</>
				)}
			</div>
		</div>
	);
}

// TODO: add a recovery index to each account state
// so that we can recover the correct account regardless of the actual index of the account created on new brwoser/devices

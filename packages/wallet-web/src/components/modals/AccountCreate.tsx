"use client";

import { useState, useEffect, useRef } from "react";
import { Loader2, PartyPopper } from "lucide-react";
import { SIGN_KEY_TYPE } from "src/backend";
import { useAccountContext } from "src/contexts";
import cn from "classnames";
import { shortenAddressSm } from "src/utils";
import { obsidionLogoDark3 } from "src/assets";

const SIGN_KEY_TYPES = [{ id: SIGN_KEY_TYPE.WEB_AUTHN, name: "Passkey" }];

// TODO: add option "use existing passkey" in account create flow...?
// then ppl can use their yubikey or face id or something for a new obsidion account.

export function AccountCreate({
	opened,
	onClose,
}: {
	opened: boolean;
	onClose: () => void;
}) {
	const { accountStorage, createAccount, createSecretKey } =
		useAccountContext();

	const [step, setStep] = useState(1);
	const [selectedSigningKeyType, setSelectedSigningKeyType] =
		useState<SIGN_KEY_TYPE>(SIGN_KEY_TYPE.WEB_AUTHN);

	const [error, setError] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const [accountCreated, setAccountCreated] = useState(false);
	const [accountAddress, setAccountAddress] = useState<string | null>(null);
	const [IsImportAccount, setIsImportAccount] = useState(false);

	const buttonRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		// Remove focus from the button when step changes
		if (buttonRef.current) {
			buttonRef.current.blur();
		}
	}, [step]);

	useEffect(() => {
		let timer: NodeJS.Timeout;
		if (accountCreated) {
			timer = setTimeout(() => {
				handleClose();
			}, 10000);
		}
		return () => clearTimeout(timer);
	}, [accountCreated]);

	console.log("step in AccountCreate: ", step);
	const handleNext = async () => {
		console.log("handleNext...");
		setError(null);

		if (step === 1) {
			console.log("step 1");
			setStep(2);
		} else if (step === 2) {
			console.log("selectedSigningKeyType: ", selectedSigningKeyType);
			// Previously Step 1
			if (selectedSigningKeyType !== null) {
				if (selectedSigningKeyType === SIGN_KEY_TYPE.WEB_AUTHN) {
					setIsLoading(true);
					try {
						await createSecretKey(IsImportAccount);
						setStep(3);
					} catch (err) {
						setError("Failed to create new Passkey");
					} finally {
						setIsLoading(false);
					}
				}
			} else {
				setError("Please select a account type");
			}
		} else if (step === 3) {
			await handleAccountCreate();
		}
	};

	// brainstorming around name
	// its possible to ask users to input a name for their account
	// and use it as name for webauthn too.
	// which makes it easier to find the correct cred id in import flow.
	// but webauthn doesnt support changing name after creation.

	// add first 4 bytes of address to webauthn name???

	const handleAccountCreate = async () => {
		setError(null);
		setIsLoading(true);

		let accountAddress: string | undefined;
		try {
			accountAddress = await createAccount(IsImportAccount);
			setAccountCreated(true);
			if (!accountAddress) return;
			setAccountAddress(accountAddress);
		} catch (err) {
			setError("Failed to create account. Please try again.");
		} finally {
			setIsLoading(false);
		}
	};

	const handleClose = () => {
		console.log("handleClose...");
		setStep(1);
		setError(null);
		setAccountCreated(false);
		// setTotalAccZero(false);
		setAccountAddress(null);
		onClose();
		console.log("handleClose done...");
	};

	const handleSwitchCreateImport = () => {
		setIsImportAccount(!IsImportAccount);
		setError(null);
	};

	const handleBack = () => {
		setError(null);
		setStep(step - 1);
	};

	if (!opened) return null;

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
			<div className="w-full max-w-[600px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
				<div className="mb-6 flex items-center justify-between">
					<h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">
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
						className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1"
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
						<PartyPopper className="h-12 w-12 text-purple-500 dark:text-blue-500" />
						<h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
							{IsImportAccount
								? "Wallet Import Successful"
								: "Wallet Creation Successful"}
						</h3>
						<p className="text-gray-600 dark:text-gray-400">
							{IsImportAccount
								? "You've successfully imported your account!"
								: "You've successfully created your account!"}
						</p>
						<p className="text-gray-600 dark:text-gray-400">
							{accountAddress
								? "Aztec Address: " + shortenAddressSm(accountAddress)
								: ""}
						</p>
						<button
							onClick={handleClose}
							className="mt-8 px-4 py-2 text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors"
						>
							Got it
						</button>
					</div>
				) : (
					<>
						<div className="space-y-6">
							{step === 1 && (
								<div>
									{IsImportAccount ? (
										<p className="p-4 mb-4 text-sm text-center dark:text-white">
											Recover your passkey credentials to import an Obsidion
											account. <br />
											Note that, currently, you can't import Aztec accounts
											created by other wallets.
										</p>
									) : (
										<div className="flex flex-col space-y-4 items-center justify-center">
											<img
												src={obsidionLogoDark3}
												alt="Obsidion Logo"
												className="w-10 h-10"
											/>
											<p className="p-4 mb-4 text-sm text-center dark:text-white">
												<strong className="text-lg block mb-1 text-gray-800 dark:text-gray-200">
													Welcome to Obsidion Wallet!
												</strong>
												<br />
												Create a passkey credential and deploy a new Aztec
												account. <br />
												{/* TODO: should take user to a better doc page */}
												<a
													href="https://docs.aztec.network/aztec/concepts/accounts/keys"
													target="_blank"
													rel="noopener noreferrer"
													className="underline text-purple-600 hover:text-purple-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
												>
													Learn more about keys in Aztec.
												</a>
											</p>
										</div>
									)}
								</div>
							)}

							{step === 2 && (
								<div className="space-y-4">
									<h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
										Select Signing Key Type
									</h3>
									{SIGN_KEY_TYPES.map((accountType, index) => (
										<label
											key={index}
											className={`flex cursor-pointer items-center space-x-3 rounded-lg border p-3 transition-colors duration-200 ${
												selectedSigningKeyType === accountType.id
													? "border-purple-500 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/50"
													: "border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800"
											}`}
										>
											<input
												type="radio"
												checked={selectedSigningKeyType === accountType.id}
												onChange={() =>
													setSelectedSigningKeyType(accountType.id)
												}
												className="h-5 w-5 accent-purple-600 dark:accent-blue-600 focus:ring-purple-500 dark:focus:ring-blue-600"
											/>
											<span className="text-gray-700 dark:text-gray-300">
												{accountType.name}
											</span>
										</label>
									))}
								</div>
							)}

							{step === 3 && (
								<div className="space-y-4">
									<h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
										Confirm Account {IsImportAccount ? "Import" : "Creation"}
									</h3>
									<p className="text-gray-600 dark:text-gray-400">
										{IsImportAccount
											? "Your passkey credential is recovered. Complete the import process?"
											: "Your passkey credential is created. Proceed to create an account?"}
									</p>
								</div>
							)}

							{error && (
								<div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
									{error}
								</div>
							)}
						</div>

						<div className="flex flex-col items-center justify-center mt-6">
							<button
								ref={buttonRef}
								onClick={handleNext}
								className={`
									w-full px-4 py-2 rounded-md font-medium transition-all duration-200 ease-in-out
									focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900
									${
										isLoading
											? "bg-purple-100 dark:bg-blue-600/30 text-purple-400 dark:text-blue-300 cursor-not-allowed"
											: "text-purple-600 bg-purple-50 hover:bg-purple-100 dark:text-white dark:bg-blue-600 dark:hover:bg-blue-700"
									}
								`}
							>
								{isLoading ? (
									<div className="flex items-center justify-center">
										<Loader2 className="mr-2 h-4 w-4 animate-spin" />
										{step === 2
											? IsImportAccount
												? "Recovering Passkey..."
												: "Creating Passkey..."
											: "Creating Account..."}
									</div>
								) : step === 3 ? (
									"Confirm"
								) : (
									"Next"
								)}
							</button>
							{step === 3 && isLoading && (
								<p className="text-sm text-gray-600 dark:text-gray-400 mt-4">
									Do not reload the page while creating account.
								</p>
							)}
							{step === 1 && (
								<>
									{IsImportAccount ? (
										<p
											onClick={handleSwitchCreateImport}
											className="underline text-sm text-purple-600 dark:text-blue-400 mt-4 cursor-pointer hover:text-purple-800 dark:hover:text-blue-300"
										>
											Create new account?
										</p>
									) : (
										<p
											onClick={handleSwitchCreateImport}
											className="underline text-sm text-purple-600 dark:text-blue-400 mt-4 cursor-pointer hover:text-purple-800 dark:hover:text-blue-300"
										>
											Already have an account?{" "}
										</p>
									)}
								</>
							)}
							{step !== 1 && !isLoading && (
								<p
									onClick={handleBack}
									className="underline text-sm text-purple-600 dark:text-blue-400 mt-4 cursor-pointer hover:text-purple-800 dark:hover:text-blue-300"
								>
									Back
								</p>
							)}
						</div>
					</>
				)}
			</div>
		</div>
	);
}

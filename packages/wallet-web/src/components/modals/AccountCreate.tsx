"use client";

import { Fr } from "@aztec/circuits.js";
import { CopyCheckIcon, Loader2, PlusCircle, Trash } from "lucide-react";
import { useEffect, useState } from "react";
import { SIGN_KEY_TYPE } from "src/backend";
import { shortenAddress } from "src/utils";

export const ACCOUNT_NAMES = [
	"Alice",
	"Bob",
	"Charlie",
	"Dave",
	"Eve",
	"Mallory",
];

const ACCOUNT_TYPES = [
	{ id: SIGN_KEY_TYPE.WEB_AUTHN, name: "Touch ID" },
	{ id: SIGN_KEY_TYPE.MULTISIG, name: "Multi Signature" },
];
const SECRET_KEY_TYPES = ["Web3Auth", "Random", "Import"];

export function AccountCreate({
	opened,
	onClose,
	onAccountCreate,
}: {
	opened: boolean;
	onClose: () => void;
	onAccountCreate: (
		label: string,
		secretKeyType: string,
		accountType: number,
		manualSecretKey?: string,
		owners?: { address: string; weight: number }[],
		threshold?: number
	) => Promise<void>;
}) {
	const [selectedAccountType, setSelectedAccountType] = useState<number | null>(
		0
	);
	// const [addresses, setAddresses] = useState<string[]>([""]);
	const [owners, setOwners] = useState<{ address: string; weight: number }[]>([
		{ address: "", weight: 1 },
	]);
	const [threshold, setThreshold] = useState<number>(1);

	const [step, setStep] = useState(1);
	const [label, setLabel] = useState(ACCOUNT_NAMES[0]);
	const [secretKeyType, setSecretKeyType] = useState(SECRET_KEY_TYPES[0]);
	const [manualSecretKey, setManualSecretKey] = useState("");

	const [copySuccess, setCopySuccess] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const [accountCreated, setAccountCreated] = useState(false);

	console.log("selectedAccountType: ", selectedAccountType);
	console.log("manualSecretKey: ", manualSecretKey);

	const copyAddress = () => {
		if (!manualSecretKey) return;
		navigator.clipboard.writeText(manualSecretKey).then(() => {
			setCopySuccess(true);
			setTimeout(() => setCopySuccess(false), 2000);
		});
	};

	useEffect(() => {
		let timer: NodeJS.Timeout;
		if (accountCreated) {
			timer = setTimeout(() => {
				onClose();
				setAccountCreated(false);
			}, 10000);
		}
		return () => clearTimeout(timer);
	}, [accountCreated, onClose]);

	useEffect(() => {
		if (secretKeyType === SECRET_KEY_TYPES[1]) {
			setManualSecretKey(Fr.random().toString());
		} else {
			setManualSecretKey("");
		}
	}, [secretKeyType]);

	const handleNext = () => {
		if (selectedAccountType !== null) {
			setStep(2);
		}
	};

	const handleAccountCreate = async () => {
		setError(null);
		setIsLoading(true);

		if (selectedAccountType === null) {
			setError("Please select an account type.");
			return;
		}

		if (selectedAccountType === SIGN_KEY_TYPE.MULTISIG) {
			if (owners.some((owner) => !owner.address)) {
				setError("All owner addresses must be provided.");
				setIsLoading(false);
				return;
			}

			const totalWeight = owners.reduce((sum, owner) => sum + owner.weight, 0);
			if (threshold > totalWeight) {
				setError(
					"Threshold cannot be greater than the total weight of all owners."
				);
				setIsLoading(false);
				return;
			}

			if (threshold > owners.length) {
				setError(
					"Threshold cannot be greater than the total number of owners."
				);
				setIsLoading(false);
				return;
			}

			if (threshold === 0) {
				setError("Threshold cannot be 0.");
				setIsLoading(false);
				return;
			}
		}

		if (secretKeyType === "Import" && !manualSecretKey) {
			setError("Manual secret key must be provided when 'Import' is selected.");
			setIsLoading(false);
			return;
		}

		console.log("onAccountCreate... ");
		try {
			await onAccountCreate(
				label,
				secretKeyType,
				selectedAccountType,
				manualSecretKey,
				owners,
				threshold
			);
			setAccountCreated(true);
		} catch (err) {
			setError("Failed to create account. Please try again.");
		} finally {
			setSelectedAccountType(null);
			setIsLoading(false);
			setStep(1);
		}
	};

	const addOwner = () => {
		setOwners([...owners, { address: "", weight: 1 }]);
	};

	const removeOwner = (index: number) => {
		const newOwners = owners.filter((_, i) => i !== index);
		setOwners(newOwners);
	};

	const updateOwner = (
		index: number,
		field: "address" | "weight",
		value: string | number
	) => {
		const newOwners = [...owners];
		if (field === "address") {
			newOwners[index].address = value as string;
		} else if (field === "weight") {
			newOwners[index].weight = value as number;
		}
		setOwners(newOwners);
	};

	if (!opened) return null;

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
			<div className="w-full max-w-[600px] min-h-[300px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
				<div className="mb-4 flex items-center justify-between">
					<h2 className="text-xl font-bold text-gray-900 dark:text-white">
						{accountCreated ? "Account Created" : "Create Account"}
					</h2>
					<button
						onClick={() => {
							onClose();
							setAccountCreated(false);
						}}
						className="focus:outline-none text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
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
					<div className="flex flex-col items-center justify-center h-[250px]">
						<p className="text-lg text-green-600 dark:text-green-400">
							Account successfully created!
						</p>
					</div>
				) : (
					<>
						{step === 1 ? (
							<>
								<div className="space-y-4">
									<p className="mb-2 text-gray-700 dark:text-gray-300">
										Select an account type:
									</p>
									{ACCOUNT_TYPES.map((accountType, index) => (
										<label
											key={index}
											className={`flex cursor-pointer items-center space-x-3 rounded-lg border p-3 transition-colors duration-200 ${
												selectedAccountType === accountType.id
													? "border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-900"
													: "border-gray-200 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-700"
											}`}
										>
											<input
												type="radio"
												checked={selectedAccountType === accountType.id}
												onChange={() => setSelectedAccountType(accountType.id)}
												className="form-radio h-5 w-5 text-blue-600 transition duration-150 ease-in-out dark:text-blue-400"
											/>
											<span className="text-gray-900 dark:text-gray-100">
												{accountType.name}
											</span>
										</label>
									))}
								</div>
								<div className="mt-6">
									<button
										onClick={handleNext}
										disabled={selectedAccountType === null}
										className="focus:ring-blue-500 focus:ring-opacity-75 w-full rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white shadow-md transition-colors duration-200 hover:bg-blue-700 focus:outline-none focus:ring-2 disabled:bg-blue-300 dark:disabled:bg-blue-800"
									>
										Next
									</button>
								</div>
							</>
						) : (
							<>
								<div className="space-y-4">
									<div>
										<label
											htmlFor="label"
											className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
										>
											Label
										</label>
										<input
											type="text"
											id="label"
											value={label}
											onChange={(e) => setLabel(e.target.value)}
											className="mt-1 block w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-blue-300 focus:ring focus:ring-blue-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
										/>
									</div>
									<div>
										<label
											htmlFor="secretKeyType"
											className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
										>
											Secret Key Type
										</label>
										<select
											id="secretKeyType"
											value={secretKeyType}
											onChange={(e) => setSecretKeyType(e.target.value)}
											className="mt-1 block w-full rounded-md border-2 border-gray-300 bg-white p-2 pr-8 shadow-sm focus:border-blue-300 focus:outline-none focus:ring focus:ring-blue-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
										>
											{SECRET_KEY_TYPES.map((type) => (
												<option key={type} value={type}>
													{type}
												</option>
											))}
										</select>
										<p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
											{secretKeyType === "Web3Auth" && (
												<>
													Detail: Use your social account, e.g. Google, to
													derive secret key through{" "}
													<a
														href="https://web3auth.io/"
														target="_blank"
														rel="noopener noreferrer"
														className="text-blue-600 hover:underline"
													>
														Web3Auth
													</a>
													. No need to manually store the key.
												</>
											)}
											{secretKeyType === "Random" &&
												"Detail: Use a randomly-generated secret key. Store the key in a secure way."}
											{secretKeyType === "Import" &&
												"Detail: Use a secret key you already have."}
										</p>

										{secretKeyType === "Random" && (
											<div className="mt-2 flex items-center">
												<p className="text-sm text-gray-600 dark:text-gray-400">
													Random secret key: {shortenAddress(manualSecretKey)}
												</p>
												<button
													onClick={copyAddress}
													className="ml-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors duration-200"
													aria-label="Copy Address"
												>
													<CopyCheckIcon className="h-4 w-4" />
												</button>
												{copySuccess && (
													<span className="ml-2 text-sm text-green-500 dark:text-green-400">
														Copied!
													</span>
												)}
											</div>
										)}
									</div>
									{secretKeyType === "Import" && (
										<div>
											<label
												htmlFor="manualSecretKey"
												className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
											>
												Manual Secret Key
											</label>
											<input
												type="text"
												id="manualSecretKey"
												value={manualSecretKey}
												onChange={(e) => setManualSecretKey(e.target.value)}
												className="mt-1 block w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-blue-300 focus:ring focus:ring-blue-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
											/>
										</div>
									)}
									<div>
										<p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
											Signing Key Type
										</p>
										<p className="text-sm text-gray-600 dark:text-gray-400">
											{
												ACCOUNT_TYPES.find(
													(type) => type.id === selectedAccountType
												)?.name
											}
										</p>
									</div>
									{selectedAccountType === SIGN_KEY_TYPE.MULTISIG && (
										<div className="space-y-2">
											<div className="flex items-center space-x-2">
												<p className="text-sm font-medium text-gray-700 dark:text-gray-300">
													Multisig Owner Addresses and Weights
												</p>
												<div className="relative group">
													<svg
														xmlns="http://www.w3.org/2000/svg"
														className="h-4 w-4 text-gray-400"
														fill="none"
														viewBox="0 0 24 24"
														stroke="currentColor"
													>
														<path
															strokeLinecap="round"
															strokeLinejoin="round"
															strokeWidth={2}
															d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
														/>
													</svg>
													<div className="absolute bottom-full left-1/2 transform -translate-x-1/2 bg-black text-white text-xs rounded py-1 px-2 hidden group-hover:block whitespace-nowrap">
														Weighst refer to signing shares allocated for each
														signer.
													</div>
												</div>
											</div>
											{owners.map((owner, index) => (
												<div
													key={index}
													className="flex items-center space-x-2"
												>
													<input
														type="text"
														value={owner.address}
														onChange={(e) =>
															updateOwner(index, "address", e.target.value)
														}
														placeholder={`Owner ${index + 1} address`}
														className="flex-grow rounded-md border-2 border-gray-300 p-2 text-sm focus:border-blue-300 focus:outline-none focus:ring focus:ring-blue-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
													/>
													<input
														type="number"
														value={owner.weight}
														onChange={(e) =>
															updateOwner(
																index,
																"weight",
																parseInt(e.target.value)
															)
														}
														className="w-16 rounded-md border-2 border-gray-300 p-2 text-sm focus:border-blue-300 focus:outline-none focus:ring focus:ring-blue-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
													/>
													{index >= 1 && (
														<button
															onClick={() => removeOwner(index)}
															className="text-gray-300 hover:text-gray-500 focus:outline-none"
														>
															<Trash className="h-5 w-5" />
														</button>
													)}
												</div>
											))}
											<button
												onClick={addOwner}
												className="flex items-center text-gray-500 space-x-1 rounded-md px-3 py-1 hover:bg-gray-100 focus:outline-none"
											>
												<PlusCircle className="h-4 w-4" />
												<span>Add owner</span>
											</button>
											<div className="mt-4">
												<label
													htmlFor="threshold"
													className="block text-sm font-medium text-gray-700 dark:text-gray-300"
												>
													Threshold
												</label>
												<input
													type="number"
													id="threshold"
													value={threshold}
													onChange={(e) =>
														setThreshold(parseInt(e.target.value))
													}
													className="mt-1 block w-full rounded-md border-2 border-gray-300 p-2 text-sm focus:border-blue-300 focus:outline-none focus:ring focus:ring-blue-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
												/>
											</div>
										</div>
									)}
								</div>
								{error && (
									<div className="my-4 rounded-md bg-red-50 p-4 dark:bg-red-900">
										<p className="text-sm text-red-700 dark:text-red-200">
											{error}
										</p>
									</div>
								)}
								<div className="mt-6 flex space-x-4">
									{isLoading ? (
										// vertical
										<div className="text-center items-center space-y-4 justify-center w-full">
											<h2 className="text-gray-800 dark:text-gray-200">
												Creating account...
											</h2>
											<Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
										</div>
									) : (
										<>
											<button
												onClick={() => setStep(1)}
												className="focus:ring-blue-500 focus:ring-opacity-75 w-1/2 rounded-lg bg-gray-300 px-4 py-2 font-semibold text-gray-700 shadow-md transition-colors duration-200 hover:bg-gray-400 focus:outline-none focus:ring-2 dark:bg-gray-600 dark:text-white dark:hover:bg-gray-500"
											>
												Back
											</button>
											<button
												onClick={handleAccountCreate}
												className="focus:ring-blue-500 focus:ring-opacity-75 w-1/2 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white shadow-md transition-colors duration-200 hover:bg-blue-700 focus:outline-none focus:ring-2"
											>
												Create
											</button>
										</>
									)}
								</div>
							</>
						)}
					</>
				)}
			</div>
		</div>
	);
}

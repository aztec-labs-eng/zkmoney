"use client";

import { useEffect, useState } from "react";
import {
	Coins,
	Eye,
	EyeOff,
	Key,
	Shield,
	ShieldCheck,
	Copy,
} from "lucide-react";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";
import { useAccountContext } from "src/contexts";

export function Security() {
	const { accountStorage } = useAccountContext();
	const { isMFAEnabled, enableMFA } = useWeb3Auth();

	const [encKeyType, setEncKeyType] = useState<string | null>(null);
	const [signKeyType, setSignKeyType] = useState<string | null>(null);
	const [secretKey, setSecretKey] = useState<string | null>(null);
	const [showSecretKey, setShowSecretKey] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [errorId, setErrorId] = useState<string | null>(null);
	const [isModalOpen, setIsModalOpen] = useState(false);

	useEffect(() => {
		if (!accountStorage) return;

		const encKeyType = accountStorage.getEncKeyTypeForCurrentAccount();
		setEncKeyType(encKeyType === 0 ? "Manual" : "Web3Auth");

		const signKeyType = accountStorage.getSignKeyTypeForCurrentAccount();
		setSignKeyType(signKeyType === 0 ? "TouchID" : "Multisig");
	}, [accountStorage]);

	const handleRevealKey = () => {
		setIsModalOpen(true);
	};

	const confirmRevealKey = () => {
		const key = accountStorage.getSecretKey();
		if (key) {
			setSecretKey(key.toString());
			setShowSecretKey(true);
		}
	};

	const closeModal = () => {
		setIsModalOpen(false);
		setShowSecretKey(false);
		setSecretKey(null);
	};

	const handleEnableMFA = async () => {
		if (isMFAEnabled) {
			setError("MFA is already enabled");
			setErrorId("enable-mfa");
		} else {
			console.log("enable MFA...");
			await enableMFA();
		}
	};

	const handleChangeKey = () => {
		console.log("change key");
		setError("Only TouchID is supported currently");
		setErrorId("change-key");
	};

	const handleEnableSpendLimit = () => {
		console.log("enable spend limit");
		setError("Not supported yet");
		setErrorId("enable-spend-limit");
	};

	const handleSetupRecovery = () => {
		console.log("setup recovery");
		setError("Not supported yet");
		setErrorId("setup-recovery");
	};

	const copyToClipboard = () => {
		if (secretKey) {
			navigator.clipboard.writeText(secretKey);
			// Optionally, show a success message or tooltip
		}
	};

	return (
		<div className="space-y-8 max-w-full">
			{/* Secret Key Section */}
			<div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
				<div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
					<div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
						<h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
							Secret Key
						</h3>
						<p className="text-sm text-gray-600 dark:text-gray-400">
							Secret Key is a master key for deriving key pairs to back your
							account, namely, nullifier key, incoming-viewing key,
							outgoing-viewing key, and note-tagging key. More details.
						</p>
					</div>

					<div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
						<div className="flex flex-col items-start lg:items-end space-y-2">
							<span className="text-sm text-gray-500 dark:text-gray-400">
								Key Type: {encKeyType}
							</span>
							{encKeyType === "Web3Auth" && (
								<span className="text-sm text-gray-500 dark:text-gray-400">
									Web3Auth MFA: {isMFAEnabled ? "Enabled" : "Not Enabled"}
								</span>
							)}
						</div>
						<div className="flex gap-3 flex-nowrap">
							<button
								onClick={handleRevealKey}
								className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
							>
								{showSecretKey ? (
									<>
										<EyeOff className="w-4 h-4 mr-2" />
										Hide Key
									</>
								) : (
									<>
										<Eye className="w-4 h-4 mr-2" />
										Reveal Key
									</>
								)}
							</button>
							{encKeyType === "Web3Auth" && !isMFAEnabled && (
								<button
									onClick={handleEnableMFA}
									className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
								>
									<Shield className="w-4 h-4 mr-2" />
									Enable MFA
								</button>
							)}
						</div>
						{error && errorId === "enable-mfa" && (
							<p className="text-red-500">{error}</p>
						)}
					</div>
				</div>
			</div>

			{/* Modal */}
			{isModalOpen && (
				<div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
					<div className="bg-white dark:bg-gray-800 p-6 rounded-md w-11/12 max-w-md">
						{!showSecretKey ? (
							<>
								<h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
									Reveal Secret Key
								</h2>
								<p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
									Are you sure you want to reveal your secret key? Make sure no
									one is watching your screen.
								</p>
								<div className="flex justify-end space-x-4">
									<button
										onClick={closeModal}
										className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-200 dark:bg-gray-700 rounded-md hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
									>
										Cancel
									</button>
									<button
										onClick={confirmRevealKey}
										className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-md hover:bg-purple-700 transition-colors inline-flex items-center"
									>
										Confirm
									</button>
								</div>
							</>
						) : (
							<>
								<h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
									Your Secret Key
								</h2>
								<div className="bg-gray-100 dark:bg-gray-700 p-4 rounded-md mb-6">
									<p className="text-sm text-gray-800 dark:text-gray-200 break-all">
										{secretKey}
									</p>
								</div>
								<div className="flex justify-between">
									<button
										onClick={copyToClipboard}
										className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-200 dark:bg-gray-700 rounded-md hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors inline-flex items-center"
									>
										<Copy className="w-4 h-4 mr-2" />
										Copy
									</button>
									<button
										onClick={closeModal}
										className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-md hover:bg-purple-700 transition-colors"
									>
										Close
									</button>
								</div>
							</>
						)}
					</div>
				</div>
			)}

			{/* Spending Key Section */}
			<div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
				<div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
					<div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
						<h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
							Spending Key
						</h3>
						<p className="text-sm text-gray-600 dark:text-gray-400">
							Spending Key is a key configured in account contract and used to
							sign messages and authorize transactions.
						</p>
					</div>

					<div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
						<span className="text-sm text-gray-500 dark:text-gray-400">
							Key Type: {signKeyType}
						</span>
						<button
							onClick={handleChangeKey}
							className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
						>
							<Key className="w-4 h-4 mr-2" />
							Change Key
						</button>
						{error && errorId === "change-key" && (
							<p className="text-red-500">{error}</p>
						)}
					</div>
				</div>
			</div>

			{/* Recovery Section */}
			<div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
				<div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
					<div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
						<h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
							Recovery (Coming Soon)
						</h3>
						<p className="text-sm text-gray-600 dark:text-gray-400">
							Choose a trusted Recoverer to recover your Obsidion Account if you
							ever lose access. Enabling the Account recovery module will
							require a transaction.{" "}
							<a
								href="/learn-more"
								className="text-purple-600 hover:text-purple-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
							>
								Learn more
							</a>
						</p>
					</div>

					<div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
						<span className="text-sm text-gray-500 dark:text-gray-400">
							Status: Not Configured
						</span>
						<button
							onClick={handleSetupRecovery}
							className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
						>
							<ShieldCheck className="w-4 h-4 mr-2" />
							Setup Recovery
						</button>
						{error && errorId === "setup-recovery" && (
							<p className="text-red-500">{error}</p>
						)}
					</div>
				</div>
			</div>

			{/* Spending Limit Section */}
			<div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
				<div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
					<h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
						Spend Limit (Coming Soon)
					</h3>
					<p className="text-sm text-gray-600 dark:text-gray-400">
						Define a spend limit for assets held in your account.{" "}
						<a
							href="/learn-more"
							className="text-purple-600 hover:text-purple-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
						>
							Learn more
						</a>
					</p>
				</div>

				<div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
					<span className="text-sm text-gray-500 dark:text-gray-400">
						Status: Not Configured
					</span>
					<button
						onClick={handleEnableSpendLimit}
						className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
					>
						<Coins className="w-4 h-4 mr-2" />
						Enable Spend Limit
					</button>
					{error && errorId === "enable-spend-limit" && (
						<p className="text-red-500">{error}</p>
					)}
				</div>
			</div>
		</div>
	);
}

"use client";

import { useState } from "react";
import { Coins, Eye, EyeOff, Key, Shield, ShieldCheck } from "lucide-react";

// TODO: implement mfa
// TODO: requires user to provide fingerprint to see secret key
// TODO: implement spend limit
export function Security() {
	const [showSecretKey, setShowSecretKey] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [errorId, setErrorId] = useState<string | null>(null);

	const handleEnableMFA = () => {
		console.log("enable MFA");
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

	return (
		<div className="space-y-8 max-w-full">
			{/* Secret Key Section */}
			<div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
				<div className="px-4">
					<div className="flex justify-between items-start mb-4">
						<h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
							Secret Key
						</h3>
						<span className="mt-2 text-sm text-gray-500 dark:text-gray-400">
							Key Type: Web3Auth
						</span>
					</div>
					<div className="space-y-4">
						<p className="px-4 max-w-[600px] text-sm text-gray-600 dark:text-gray-400">
							Secret Key is a master key for deriving key pairs to back your
							account, namely, nullifier key, incoming-viewing key,
							outgoing-viewing key, and note-tagging key. More details.
						</p>
						<div className="flex gap-3">
							<button
								onClick={() => setShowSecretKey(!showSecretKey)}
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
							<button
								onClick={handleEnableMFA}
								className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
							>
								<Shield className="w-4 h-4 mr-2" />
								Enable MFA
							</button>
						</div>
					</div>
				</div>
			</div>

			{/* Spending Key Section */}
			<div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
				<div className="px-4">
					<div className="flex justify-between items-start mb-4">
						<p className="text-xl font-semibold text-gray-800 dark:text-gray-200">
							Spending Key
						</p>
						<span className="mt-2  text-sm text-gray-500 dark:text-gray-400">
							Key Type: TouchID
						</span>
					</div>
					<div className="space-y-4">
						<p className="px-4 max-w-[600px] text-sm text-gray-600 dark:text-gray-400">
							Spending Key is a key configured in account contract and used to
							sign messages and authorize transactions.
						</p>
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
				<div className="px-4">
					<div className="flex justify-between items-start mb-4">
						<h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
							Recovery (Coming Soon)
						</h3>
						<span className="mt-2 text-sm text-gray-500 dark:text-gray-400">
							Status: Not Configured
						</span>
					</div>
					<div className="space-y-4">
						<p className="px-4 max-w-[600px]  text-sm text-gray-600 dark:text-gray-400">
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
			<div className="px-4">
				<div className="flex justify-between items-start mb-4">
					<h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
						Spend Limit (Coming Soon)
					</h3>
					<span className="mt-2 text-sm text-gray-500 dark:text-gray-400">
						Status: Not Configured
					</span>
				</div>
				<div className="space-y-4">
					<p className="px-4 max-w-[600px] text-sm text-gray-600 dark:text-gray-400">
						Define a spend limit for assets held in your account.{" "}
						<a
							href="/learn-more"
							className="text-purple-600 hover:text-purple-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
						>
							Learn more
						</a>
					</p>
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

"use client";

import { useEffect, useState } from "react";
import { Bell, Sun, Moon, Menu } from "lucide-react";
import { Asset, AssetDetails } from "../components/AssetDetails";
import { Transactions } from "../components/Transactions";
import { Account } from "../components/Account";
import { useAccount, useTheme } from "src/hooks";
import { Balance } from "src/components/Balances";
import { SideMenuBar } from "src/components/SideMenuBar";
import { aztecLogoDark, aztecLogoLight, obsidionLogoDark3 } from "src/assets";
import { MultisigRequests } from "src/components/MultisigTxQueue";

export function Home() {
	const accountHook = useAccount();
	const [isSidebarOpen, setIsSidebarOpen] = useState(true);
	const { isDarkMode, toggleTheme } = useTheme();
	const [assets, setAssets] = useState<Asset[] | null>(null);
	const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(
		undefined
	);

	const [activeTab, setActiveTab] = useState("balance");
	const [selectedAction, setSelectedAction] = useState<string | undefined>(
		undefined
	);

	return (
		<div className="flex min-h-screen bg-gray-50 dark:bg-gray-800">
			{/* Sidebar */}
			<SideMenuBar
				isDarkMode={isDarkMode}
				isSidebarOpen={isSidebarOpen}
				setIsSidebarOpen={setIsSidebarOpen}
				setSelectedAction={setSelectedAction}
				setSelectedAsset={setSelectedAsset}
			/>
			{/* Main Content */}
			<div className="flex-1 flex flex-col">
				{/* Header */}
				<header className="h-16 flex items-center justify-between px-4 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
					<div className="flex items-center">
						<button
							onClick={() => setIsSidebarOpen(!isSidebarOpen)}
							className="md:hidden p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 mr-2"
						>
							<Menu className="w-6 h-6" />
						</button>
						<img
							src={obsidionLogoDark3}
							alt="Obsidion Logo"
							className="md:hidden w-6 h-6"
						/>
					</div>
					<div className="flex items-center gap-4 mr-4">
						<button
							onClick={() => toggleTheme()}
							className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
						>
							{isDarkMode ? (
								<Sun className="w-5 h-5" />
							) : (
								<Moon className="w-5 h-5" />
							)}
						</button>
						<button className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700">
							<Bell className="w-5 h-5" />
						</button>
					</div>
				</header>
				<div
					className="flex-1 p-4 bg-gray-100 dark:bg-gray-800"
					style={{
						background: isDarkMode
							? "linear-gradient(135deg, #0c0c0c, #191919)"
							: "linear-gradient(0deg, #F9F5FD, #F9F5FD)",
					}}
				>
					<div className="flex flex-col h-full">
						{/* Content */}
						<Account accountHook={accountHook} />

						{/* Balance/Transactions Section */}
						<div className="bg-white dark:bg-gray-900 rounded-lg shadow-md overflow-hidden">
							<div className="flex border-b border-gray-200 dark:border-gray-700">
								<button
									onClick={() => setActiveTab("balance")}
									className={`px-4 py-2 text-lg font-medium ${
										activeTab === "balance"
											? "text-purple-600 dark:text-blue-400 border-b-2 border-purple-600 dark:border-blue-400"
											: "text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100"
									}`}
								>
									Balance
								</button>
								<button
									onClick={() => setActiveTab("transactions")}
									className={`px-4 py-2 text-lg font-medium ${
										activeTab === "transactions"
											? "text-purple-600 dark:text-blue-400 border-b-2 border-purple-600 dark:border-blue-400"
											: "text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100"
									}`}
								>
									Transactions
								</button>
								<button
									onClick={() => setActiveTab("multisig")}
									className={`px-4 py-2 text-lg font-medium ${
										activeTab === "multisig"
											? "text-purple-600 dark:text-blue-400 border-b-2 border-purple-600 dark:border-blue-400"
											: "text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100"
									}`}
								>
									Multisig Txs
								</button>
							</div>

							<div className="p-6">
								{activeTab === "balance" && accountHook.accountTokenService && (
									<Balance
										accountTokenService={accountHook.accountTokenService}
										setSelectedAsset={setSelectedAsset}
										assets={assets}
										setAssets={setAssets}
									/>
								)}

								{activeTab === "transactions" && <Transactions />}
								{activeTab === "multisig" && (
									<MultisigRequests accountHook={accountHook} />
								)}
							</div>
						</div>
						<div className="flex justify-center items-center mt-10 pb-10">
							<p
								className={`text-[16px] mr-[6px] opacity-50 cursor-pointer ${
									isDarkMode ? "text-white" : "text-black"
								}`}
							>
								Powered by
							</p>
							<img
								src={isDarkMode ? aztecLogoLight : aztecLogoDark}
								alt="Aztec logo"
								width={80}
								height={80}
							/>
						</div>
					</div>
				</div>
				{(selectedAsset !== undefined || selectedAction !== undefined) && (
					<>
						<div
							className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
							onClick={() => {
								setSelectedAsset(undefined);
								setSelectedAction(undefined);
							}}
						/>
						<AssetDetails
							accountHook={accountHook}
							initialAsset={selectedAsset}
							action={selectedAction ?? ""}
							assets={assets ?? []}
							onClose={() => {
								setSelectedAsset(undefined);
								setSelectedAction(undefined);
							}}
						/>
					</>
				)}
			</div>
		</div>
	);
}

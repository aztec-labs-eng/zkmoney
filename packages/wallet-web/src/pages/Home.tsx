"use client";

import { useState } from "react";
import { Asset, AssetDetails } from "../components/AssetDetails";
import { Transactions } from "../components/Transactions";
import { Account } from "../components/Account";
import { useAccount } from "src/hooks";
import { Balance } from "src/components/Balances";
import { SideMenuBar } from "src/components/SideMenuBar";
import { aztecLogoDark, aztecLogoLight } from "src/assets";
import { Header } from "src/components/Header";
import { DappExplorer } from "src/components/DappExplorer";
import { useSelectedAction } from "src/hooks/usePage";
import { useThemeContext } from "src/components/contexts/Theme";
import { AddressBook } from "src/components/AddressBook";

export function Home() {
	const accountHook = useAccount();
	const [isSidebarOpen, setIsSidebarOpen] = useState(true);
	const { isDarkMode } = useThemeContext();
	const [assets, setAssets] = useState<Asset[] | null>(null);
	const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(
		undefined
	);

	const [activeTab, setActiveTab] = useState("balance");
	const { selectedAction, updateSelectedAction } = useSelectedAction();

	console.log("selectedAction: ", selectedAction);

	return (
		<div className="flex min-h-screen bg-gray-50 dark:bg-gray-800">
			{/* Sidebar */}
			<SideMenuBar
				isSidebarOpen={isSidebarOpen}
				selectedAction={selectedAction}
				setIsSidebarOpen={setIsSidebarOpen}
				setSelectedAction={updateSelectedAction}
				setSelectedAsset={setSelectedAsset}
			/>
			{/* Main Content */}
			<div className="flex-1 flex flex-col">
				{/* Header */}
				<Header
					isSidebarOpen={isSidebarOpen}
					setIsSidebarOpen={setIsSidebarOpen}
				/>
				<div
					className="flex-1 p-4 bg-gray-100 dark:bg-gray-800"
					style={{
						background: isDarkMode
							? "linear-gradient(135deg, #0c0c0c, #191919)"
							: "linear-gradient(0deg, #F9F5FD, #F9F5FD)",
					}}
				>
					<div className="flex flex-col h-full">
						{selectedAction === "apps" && <DappExplorer />}
						{selectedAction === "addressbook" && (
							<AddressBook
								walletAddress={accountHook.kernelAccount
									?.getAddress()
									.toString()}
							/>
						)}
						{/* Content */}

						{selectedAction !== "apps" && selectedAction !== "addressbook" && (
							<>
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
									</div>

									<div className="p-6">
										{activeTab === "balance" &&
											accountHook.accountTokenService && (
												<Balance
													accountTokenService={accountHook.accountTokenService}
													setSelectedAsset={setSelectedAsset}
													assets={assets}
													setAssets={setAssets}
												/>
											)}

										{activeTab === "transactions" &&
											accountHook.accountTransactionService && (
												<Transactions
													accountTransactionService={
														accountHook.accountTransactionService
													}
												/>
											)}
									</div>
								</div>
							</>
						)}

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
				</div>{" "}
				<>
					{(selectedAsset ||
						selectedAction === "send" ||
						selectedAction === "receive" ||
						selectedAction === "shield" ||
						selectedAction === "unshield") && (
						<>
							<div
								className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
								onClick={() => {
									setSelectedAsset(undefined);
									updateSelectedAction(undefined);
								}}
							/>
							<AssetDetails
								accountHook={accountHook}
								initialAsset={selectedAsset}
								selectedMethod={selectedAction ?? ""}
								setSelectedMethod={updateSelectedAction}
								assets={assets ?? []}
								onClose={() => {
									setSelectedAsset(undefined);
									updateSelectedAction(undefined);
								}}
							/>
						</>
					)}
				</>
			</div>
		</div>
	);
}

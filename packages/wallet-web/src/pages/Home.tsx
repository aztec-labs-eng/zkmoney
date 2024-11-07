"use client";

import { useEffect, useState } from "react";
import { Bell, Sun, Moon, Menu } from "lucide-react";
import { AssetDetails, assets } from "../components/AssetDetails";
import { Transactions } from "../components/Transactions";
import { Account } from "../components/Account";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";
import { useAccount } from "src/hooks";
import { Balance } from "src/components/Balances";
import { SideMenuBar } from "src/components/SideMenuBar";
import { aztecLogoDark, aztecLogoLight } from "src/assets";

// Account Information
const account = {
	name: "Alice",
	address: "0x1b08255d933b1ccc99175ff7fe6b9a996f63292a84a85915abdadc7ea39404a7",
	accountType: "Touch ID",
};

export function Home() {
	const { web3Auth, provider } = useWeb3Auth();
	const { kernelAccount, createAccount, switchAccount } = useAccount();
	const [modalOpen, setModalOpen] = useState<boolean>(false);

	const [isSidebarOpen, setIsSidebarOpen] = useState(true);
	const [isDarkMode, setIsDarkMode] = useState(false);
	const [selectedAsset, setSelectedAsset] = useState<
		(typeof assets)[0] | undefined
	>(undefined);
	const [activeTab, setActiveTab] = useState("balance");
	const [selectedAction, setSelectedAction] = useState<string | undefined>(
		undefined
	);

	useEffect(() => {
		if (isDarkMode) {
			document.documentElement.classList.add("dark");
		} else {
			document.documentElement.classList.remove("dark");
		}
	}, [isDarkMode]);

	const handleCreateAccount = async () => {
		console.log("handleCreateAccount...");
		createAccount();
	};

	const handleWeb3AuthLogin = async () => {
		await web3Auth?.connect();
	};

	const handleAccountChange = (index: number) => {
		console.log("handleAccountChange...");
		console.log("index: ", index);
		switchAccount(index);
		setModalOpen(false);
	};

	const handleAccountSwitchModal = (isOpen: boolean) => {
		setModalOpen(isOpen);
	};

	return (
		<div className="flex min-h-screen bg-gray-50">
			{/* Sidebar */}
			<SideMenuBar
				isSidebarOpen={isSidebarOpen}
				setIsSidebarOpen={setIsSidebarOpen}
				setSelectedAction={setSelectedAction}
				setSelectedAsset={setSelectedAsset}
			/>
			{/* Main Content */}
			<div className="flex-1">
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
							src="https://hebbkx1anhila5yf.public.blob.vercel-storage.com/2024-11-06%2013.05.42.jpg-FnAvan1o6MedvqWowXIOl1Q2JgZwrM.jpeg"
							alt="Obsidion Logo"
							className="md:hidden w-6 h-6"
						/>
					</div>
					<div className="flex items-center gap-4 mr-4">
						<button
							onClick={() => setIsDarkMode(!isDarkMode)}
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
				<div className="p-4 bg-gray-100 dark:bg-gray-800">
					{/* Content */}

					<Account
						web3Auth={web3Auth}
						provider={provider}
						kernelAccount={kernelAccount}
						accountSwitchModalOpen={modalOpen}
						handleCreateAccount={handleCreateAccount}
						handleWeb3AuthLogin={handleWeb3AuthLogin}
						handleAccountChange={handleAccountChange}
						setAccountSwitchModalOpen={handleAccountSwitchModal}
						createAccount={createAccount}
					/>

					{/* Balance/Transactions Section */}
					<div className="bg-white dark:bg-gray-900 rounded-lg shadow-md overflow-hidden">
						<div className="flex border-b border-gray-200 dark:border-gray-700">
							<button
								onClick={() => setActiveTab("balance")}
								className={`px-4 py-2 text-lg font-medium ${
									activeTab === "balance"
										? "text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400"
										: "text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100"
								}`}
							>
								Balance
							</button>
							<button
								onClick={() => setActiveTab("transactions")}
								className={`px-4 py-2 text-lg font-medium ${
									activeTab === "transactions"
										? "text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400"
										: "text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100"
								}`}
							>
								Transactions
							</button>
						</div>

						<div className="p-6">
							{activeTab === "balance" && (
								<Balance assets={assets} setSelectedAsset={setSelectedAsset} />
							)}

							{activeTab === "transactions" && <Transactions />}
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
						walletAddress={account.address}
						initialAsset={selectedAsset}
						action={selectedAction ?? ""}
						onClose={() => {
							setSelectedAsset(undefined);
							setSelectedAction(undefined);
						}}
					/>
				</>
			)}
		</div>
	);
}

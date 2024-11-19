"use client";

import { useState } from "react";
import {
	SideMenuBar,
	Header,
	DappExplorer,
	AddressBook,
	Settings,
	AssetDetails,
	Home,
} from "src/components";
import {
	useAccount,
	useAsset,
	useSelectedAction,
	useSelectedPage,
} from "src/hooks";
import { aztecLogoDark, aztecLogoLight } from "src/assets";
import { useThemeContext } from "src/contexts/Theme";

export function Main() {
	const accountHook = useAccount();
	const assetHook = useAsset(accountHook);
	const { isDarkMode } = useThemeContext();
	const { selectedPage, updateSelectedPage } = useSelectedPage("");
	const { selectedAction, updateSelectedAction, isAssetAction } =
		useSelectedAction();

	console.log("selectedAction: ", selectedAction);
	console.log("selectedPage: ", selectedPage);

	const [isSidebarOpen, setIsSidebarOpen] = useState(true);

	return (
		<div className="flex min-h-screen bg-gray-50 dark:bg-gray-800">
			{/* Sidebar */}
			<SideMenuBar
				isSidebarOpen={isSidebarOpen}
				selectedAction={selectedAction}
				setIsSidebarOpen={setIsSidebarOpen}
				setSelectedAction={updateSelectedAction}
				setSelectedAsset={assetHook.setSelectedAsset}
				selectedPage={selectedPage}
				updateSelectedPage={updateSelectedPage}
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
							: "#F9F5FD",
					}}
				>
					<div className="flex flex-col h-full">
						{/* Content */}
						{selectedPage === "" ? (
							<Home accountHook={accountHook} assetHook={assetHook} />
						) : selectedPage === "apps" ? (
							<DappExplorer />
						) : selectedPage === "addressbook" ? (
							<AddressBook
								walletAddress={accountHook.kernelAccount
									?.getAddress()
									.toString()}
							/>
						) : selectedPage === "settings" ? (
							<Settings />
						) : null}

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
					{(assetHook.selectedAsset || isAssetAction(selectedAction ?? "")) && (
						<>
							<div
								className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
								onClick={() => {
									assetHook.setSelectedAsset(undefined);
									updateSelectedAction(undefined);
								}}
							/>
							<AssetDetails
								accountHook={accountHook}
								assetHook={assetHook}
								selectedMethod={selectedAction ?? ""}
								setSelectedMethod={updateSelectedAction}
								onClose={() => {
									assetHook.setSelectedAsset(undefined);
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

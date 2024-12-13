"use client";

import { useEffect, useState } from "react";
import {
	GlassWater,
	Loader2,
	PlusCircleIcon,
	RefreshCcw,
	GlobeIcon,
	Shield,
	Send,
	ShieldOff,
	MinusCircleIcon,
} from "lucide-react";
import { AddTokenModal } from "./modals/AddToken";
import { useAssetContext } from "src/contexts/useAssetContext";
import numeral from "numeral";
import { Asset } from "src/utils/types";
import { useConfigContext } from "src/contexts";

const ITEMS_PER_PAGE = 10;

// create dummy assets
// const dummyAssets: Asset[] = Array.from({ length: 14 }, (_, index) => ({
// 	name: `Asset ${index}`,
// 	symbol: `ASSET${index}`,
// 	address: `0x${(Math.random() * 1e18).toString(16).padStart(40, "0")}`,
// 	decimals: 18,
// 	balance: 100,
// 	publicBalance: 100,
// 	privateBalance: 100,
// 	price: parseFloat((Math.random() * 100).toFixed(2)),
// 	change: parseFloat((Math.random() * 20 - 10).toFixed(2)),
// 	changeAmount: parseFloat((Math.random() * 20 - 10).toFixed(2)),
// 	logo: ``,
// }));

export function Balance() {
	const {
		assets,
		loadAssets,
		assetsLoading,
		setSelectedAsset,
		accountTokenService,
	} = useAssetContext();
	const { selectedAction, updateSelectedAction, isAssetAction } =
		useConfigContext();
	// const { loadAssets, setSelectedAsset, tokenService } = useAssetContext;
	// const assets = dummyAssets;

	const [isFaucetLoading, setIsFaucetLoading] = useState(false);

	const [isAddTokenModalOpen, setIsAddTokenModalOpen] = useState(false);
	const [currentPage, setCurrentPage] = useState(1);

	const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
	const endIndex = startIndex + ITEMS_PER_PAGE;
	const currentAssets = assets?.slice(startIndex, endIndex) || [];

	const openModal = () => setIsAddTokenModalOpen(true);
	const closeModal = () => setIsAddTokenModalOpen(false);

	const handleGetAssetSkipLocal = async () => {
		console.log("handleGetAssetSkipLocal...");
		await loadAssets(true);
	};

	useEffect(() => {
		const handleGetAssets = async () => {
			console.log("handleGetAssets...");
			await loadAssets();
		};

		handleGetAssets();
	}, [accountTokenService]);

	const handleFaucet = async () => {
		console.log("handleFaucet...");
		if (!accountTokenService) return;
		console.log("accountTokenService in Balances.tsx", accountTokenService);
		setIsFaucetLoading(true);
		await accountTokenService.deployAndFaucet();
		setIsFaucetLoading(false);
		console.log("handleFaucet after await");
		await handleGetAssetSkipLocal();
	};

	const handleAddToken = async (
		address: string,
		name: string,
		symbol: string,
		decimals: number
	) => {
		if (!accountTokenService) return;
		await accountTokenService.addToken(address, name, symbol, decimals);
		loadAssets(true);
		closeModal();
	};

	const getAssetPrivateBalancePercentage = (asset: Asset) => {
		return (
			((asset.privateBalance * asset.price) /
				(asset.balance * asset.price || 1)) *
			100
		).toFixed(2);
	};

	return (
		<>
			<div className="px-6 py-4">
				<div className="flex gap-4 items-center mb-1">
					<p className="text-xl font-semibold text-gray-800 dark:text-white">
						Assets
					</p>
					<div className="flex items-center gap-2">
						<div className="group relative">
							<button
								onClick={handleGetAssetSkipLocal}
								className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
							>
								{assetsLoading ? (
									<Loader2 className="w-4 h-4 animate-spin" />
								) : (
									<RefreshCcw className="w-4 h-4" />
								)}
							</button>
							<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
								{assetsLoading ? "Updating Balance" : "Refresh"}
							</span>
						</div>
						<div className="group relative">
							<button
								onClick={handleFaucet}
								className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
							>
								{isFaucetLoading ? (
									<Loader2 className="w-4 h-4 animate-spin" />
								) : (
									<GlassWater className="w-4 h-4" />
								)}
							</button>
							<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
								{isFaucetLoading
									? "Getting Faucet Tokens"
									: "Claim Faucet Tokens"}
							</span>
						</div>
						<div className="group relative">
							<button
								onClick={openModal}
								className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
							>
								<PlusCircleIcon className="w-4 h-4" />
							</button>
							<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
								Add Token
							</span>
						</div>
						<div className="group relative">
							<button
								// onClick={openModal}
								className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
							>
								<MinusCircleIcon className="w-4 h-4" />
							</button>
							<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
								Remove Token
							</span>
						</div>
					</div>
				</div>
				<div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 mt-8">
					{currentAssets.map((asset, index) => (
						<div
							key={index}
							className="bg-white dark:bg-gray-800 rounded-lg p-4 mb-4 shadow-sm border border-gray-200 dark:border-gray-700 w-full"
						>
							<div className="flex flex-col gap-4">
								{/* Asset Header */}
								<div className="flex items-center gap-2">
									{asset.logo !== "" && (
										<img src={asset.logo} alt="logo" className="w-8 h-8" />
									)}
									<div>
										<p className="font-medium text-gray-800 dark:text-gray-200">
											{asset.name}
										</p>
										<p className="text-xs text-gray-400">
											{numeral(asset.price).format("$0,0.00")}
										</p>
									</div>
								</div>

								{/* Balance Section */}
								<div className="flex flex-col gap-3">
									<div className="flex gap-2 justify-between">
										<div className="flex flex-col">
											<p className="text-sm text-primary/80 font-semibold dark:text-white">
												{numeral(asset.balance * asset.price).format("$0,0.00")}
											</p>
											<p className="text-[10px] text-gray-400">
												{numeral(asset.balance).format("0,0.[00]")}{" "}
												{asset.symbol}
											</p>
										</div>

										{/* Actions */}
										<div className="flex items-center justify-end gap-2">
											<div className="group relative">
												<button
													onClick={() => {
														updateSelectedAction("send");
														setSelectedAsset(asset);
													}}
													className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
													// title="Send"
												>
													<Send className="w-4 h-4" />
												</button>
												<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
													Send
												</span>
											</div>
											<div className="group relative">
												<button
													onClick={() => {
														updateSelectedAction("shield");
														setSelectedAsset(asset);
													}}
													className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
												>
													<Shield className="w-4 h-4" />
												</button>
												<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
													Shield
												</span>
											</div>
											<div className="group relative">
												<button
													onClick={() => {
														updateSelectedAction("unshield");
														setSelectedAsset(asset);
													}}
													className="p-1.5 text-sm font-medium text-primary/80 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
												>
													<ShieldOff className="w-4 h-4" />
												</button>
												<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
													Unshield
												</span>
											</div>
										</div>
									</div>

									<div className=" w-full rounded-lg gap-2 flex">
										{asset.privateBalance > 0 && (
											<div
												style={{
													width: `${getAssetPrivateBalancePercentage(asset)}%`,
													minWidth: "fit-content",
												}}
												className="bg-primary/80 dark:bg-blue-900 h-full rounded-lg flex items-center justify-between px-3 py-2 gap-2 font-semibold shadow-md"
											>
												<div className="flex flex-col">
													<p className="text-white text-sm">
														{numeral(asset.privateBalance * asset.price).format(
															"$0,0.00"
														)}
													</p>
													<p className="text-[10px] text-white/50">
														{numeral(asset.privateBalance).format("0,0.[00]")}{" "}
														{asset.symbol}
													</p>
												</div>
												<Shield className="w-3 h-3 text-white flex-shrink-0" />
											</div>
										)}
										{asset.publicBalance > 0 && (
											<div
												className="h-full flex-1 rounded-lg bg-[#F9F5FD] dark:bg-gray-700 flex items-center justify-between px-3 py-2 gap-2 font-semibold"
												style={{ minWidth: "fit-content" }}
											>
												<GlobeIcon className="w-3 h-3 text-primary/80 dark:text-white flex-shrink-0" />
												<div className="flex flex-col">
													<p className="text-primary/80 dark:text-white text-sm">
														{numeral(asset.publicBalance * asset.price).format(
															"$0,0.00"
														)}
													</p>
													<p className="text-[10px] text-primary/50 dark:text-white/50">
														{numeral(asset.publicBalance).format("0,0")}{" "}
														{asset.symbol}
													</p>
												</div>
											</div>
										)}
									</div>
								</div>
							</div>
						</div>
					))}
				</div>
				{!assets ||
					(assets.length === 0 && (
						<div className="py-5 mt-4 items-center text-center space-y-4">
							{assetsLoading ? (
								<>
									<h2 className="text-gray-800 dark:text-gray-200">
										Loading assets...
									</h2>
									<Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
								</>
							) : (
								<>
									<h2 className="text-gray-800 dark:text-gray-200">
										No assets found
									</h2>
								</>
							)}
						</div>
					))}
			</div>

			<AddTokenModal
				opened={isAddTokenModalOpen}
				onClose={closeModal}
				onSave={handleAddToken}
			/>
		</>
	);
}

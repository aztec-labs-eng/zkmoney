import { useEffect, useState } from "react";
import { AccountTokenService } from "src/backend/services";
import { GlassWater, Loader2, PlusCircleIcon, RefreshCcw } from "lucide-react";
import { useAsset } from "src/hooks/useAsset";
import { AddTokenModal } from "./modals/AddToken";
import { TokenContract } from "@aztec/noir-contracts.js";
import { AztecAddress } from "@aztec/circuits.js";
import { getTestAccounts } from "src/utils";

export type TotalBalanceValues = {
	totalCryptoUSD: number;
	totalPublicUSD: number;
	totalPrivateUSD: number;
};

export function Balance({
	accountTokenService,
	assetHook,
}: {
	accountTokenService: AccountTokenService;
	assetHook: ReturnType<typeof useAsset>;
}) {
	const { assets, loadAssets, setSelectedAsset, tokenService } = assetHook;

	const [totalBalanceValue, setTotalBalanceValue] =
		useState<TotalBalanceValues | null>(null);
	const [isFaucetLoading, setIsFaucetLoading] = useState(false);
	const [assetsLoading, setAssetsLoading] = useState(false);

	const [isAddTokenModalOpen, setIsAddTokenModalOpen] = useState(false);
	const openModal = () => setIsAddTokenModalOpen(true);
	const closeModal = () => setIsAddTokenModalOpen(false);

	console.log("assets: ", assets);

	const handleGetAssetSkipLocal = async () => {
		setAssetsLoading(true);
		await loadAssets(true);
		setAssetsLoading(false);
	};

	useEffect(() => {
		const handleGetAssets = async () => {
			setAssetsLoading(true);
			await loadAssets();
			setAssetsLoading(false);
		};

		handleGetAssets();
	}, []);

	useEffect(() => {
		if (!assets) return;
		const totalCryptoUSD = assets.reduce(
			(acc, asset) => acc + asset.balance * asset.price,
			0
		);
		const totalPublicUSD = assets.reduce(
			(acc, asset) => acc + asset.publicBalance * asset.price,
			0
		);
		const totalPrivateUSD = assets.reduce(
			(acc, asset) => acc + asset.privateBalance * asset.price,
			0
		);

		setTotalBalanceValue({ totalCryptoUSD, totalPublicUSD, totalPrivateUSD });
	}, [assets]);

	const handleFaucet = async () => {
		setIsFaucetLoading(true);
		await accountTokenService.deployAndFaucet();
		setIsFaucetLoading(false);
		await handleGetAssetSkipLocal();
	};

	const handleAddToken = async (
		address: string,
		name: string,
		symbol: string,
		decimals: number
	) => {
		console.log("handleAddToken...");
		// TODO: validate if its a valid token

		await accountTokenService.addToken(address, name, symbol, decimals);
		closeModal();
	};

	return (
		<>
			<div>
				<div className="mb-4">
					<div className="flex items-center justify-between">
						<div>
							<h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
								Balance{" "}
								{totalBalanceValue
									? `$${totalBalanceValue.totalCryptoUSD.toFixed(2)}`
									: ""}
							</h2>
							<p className="text-sm text-gray-600 dark:text-gray-400">
								Public: $
								{totalBalanceValue
									? totalBalanceValue.totalPublicUSD.toFixed(2)
									: "0"}{" "}
								| Private: $
								{totalBalanceValue
									? totalBalanceValue.totalPrivateUSD.toFixed(2)
									: "0"}
							</p>
						</div>
						<div className="flex items-center gap-2 ">
							<div className="group relative">
								<button className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap">
									{assetsLoading ? (
										<Loader2 className="w-4 h-4 animate-spin" />
									) : (
										<RefreshCcw
											className="w-4 h-4"
											onClick={() => handleGetAssetSkipLocal()}
										/>
									)}
								</button>
								<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
									{assetsLoading ? "Updating Balance" : "Refresh"}
								</span>
							</div>

							<div className="group relative">
								<button
									onClick={() => handleFaucet()}
									className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
								>
									{isFaucetLoading ? (
										<Loader2 className="w-4 h-4 animate-spin" />
									) : (
										<GlassWater className="w-4 h-4" />
									)}
								</button>
								<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
									{isFaucetLoading ? "Getting Faucet" : "Get Faucet"}
								</span>
							</div>

							<div className="group relative">
								<button
									onClick={() => openModal()}
									className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
								>
									<PlusCircleIcon className="w-4 h-4" />
								</button>
								<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
									Add Token{" "}
								</span>
							</div>
						</div>
					</div>
				</div>
				<div className="overflow-x-auto">
					<table className="w-full min-w-[450px]">
						<thead>
							<tr className="border-b border-gray-200 dark:border-gray-700">
								<th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
									Assets
								</th>
								<th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
									Total Balance
								</th>
								<th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 hidden sm:table-cell">
									Public Balance
								</th>
								<th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 hidden sm:table-cell">
									Private Balance
								</th>
								<th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 hidden sm:table-cell">
									Price
								</th>
								<th className="text-right py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
									Actions
								</th>
							</tr>
						</thead>
						<tbody>
							{assets &&
								assets.map((asset, index) => (
									<tr
										key={index}
										className="border-b border-gray-200 dark:border-gray-700 last:border-0"
									>
										<td className="py-3 px-4">
											<div className="flex items-center gap-2">
												<img src={asset.logo} alt="logo" className="w-6 h-6" />
												<div className="font-medium text-gray-800 dark:text-gray-200">
													{asset.name}
												</div>
											</div>
										</td>
										<td className="py-3 px-4">
											<div className="text-gray-800 dark:text-gray-200">
												${(asset.balance * asset.price).toFixed(2)}
											</div>

											<div className="text-sm text-gray-600 dark:text-gray-200">
												{asset.balance} {asset.symbol}
											</div>
										</td>
										<td className="py-3 px-4 dark:text-gray-200 hidden sm:table-cell">
											<div className="text-gray-800 dark:text-gray-200">
												${(asset.publicBalance * asset.price).toFixed(2)}
											</div>
											<div className="text-sm text-gray-600 dark:text-gray-200">
												{asset.publicBalance} {asset.symbol}
											</div>
										</td>
										<td className="py-3 px-4 dark:text-gray-200 hidden sm:table-cell">
											<div className="text-gray-800 dark:text-gray-200">
												${(asset.privateBalance * asset.price).toFixed(2)}
											</div>
											<div className="text-sm text-gray-600 dark:text-gray-200">
												{asset.privateBalance} {asset.symbol}
											</div>
										</td>
										<td className="py-3 px-4 dark:text-gray-200 hidden sm:table-cell">
											<div className="text-gray-800 dark:text-gray-200">
												${asset.price.toFixed(2)}
											</div>
											<div
												className={`text-sm  ${
													asset.change >= 0 ? "text-green-500" : "text-red-500"
												}`}
											>
												{asset.change}%
											</div>
										</td>
										<td className="py-3 px-4 text-right">
											<button
												onClick={() => setSelectedAsset(asset)}
												className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
											>
												Manage
											</button>
										</td>
									</tr>
								))}
						</tbody>
					</table>

					{!assets && (
						<div className="py-5 items-center text-center space-y-4">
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
					)}
				</div>
			</div>
			<AddTokenModal
				opened={isAddTokenModalOpen}
				onClose={closeModal}
				onSave={handleAddToken}
			/>
		</>
	);
}

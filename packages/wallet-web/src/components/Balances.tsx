import { useEffect, useState } from "react";
import { AccountTokenService } from "src/backend/services";
import { Asset } from "./AssetDetails";
import { daiLogo, ethLogo, usdcLogo } from "src/assets";
import { GlassWater, Loader, Loader2, RefreshCcw } from "lucide-react";

type BalanceProps = {
	accountTokenService: AccountTokenService;
	setSelectedAsset: (asset: Asset | undefined) => void;
	assets: Asset[] | null;
	setAssets: (assets: Asset[] | null) => void;
};

type BalanceValue = {
	totalCryptoUSD: number;
	totalPublicUSD: number;
	totalPrivateUSD: number;
};

const ASSET_CONSTANTS = {
	ETH: {
		price: 2851.77,
		change: 1.34,
		changeAmount: 164.64,
		logo: ethLogo,
	},
	DAI: {
		price: 1.0,
		change: 0.02,
		changeAmount: 0.12,
		logo: daiLogo,
	},
	USDC: {
		price: 1.0,
		change: 0.02,
		changeAmount: 0.12,
		logo: usdcLogo,
	},
};

export function Balance({
	accountTokenService,
	setSelectedAsset,
	assets,
	setAssets,
}: BalanceProps) {
	// assets state
	// const [assets, setAssets] = useState<Asset[] | null>(null);
	const [balanceValue, setBalanceValue] = useState<BalanceValue | null>(null);
	const [isFaucetLoading, setIsFaucetLoading] = useState(false);
	const [assetsLoading, setAssetsLoading] = useState(false);

	console.log("assets: ", assets);

	const getAssets = async () => {
		if (!accountTokenService) return;
		setAssetsLoading(true);

		const tokens = accountTokenService.getCurrentAccountTokens();
		console.log("tokens.length: ", tokens.length);

		if (tokens.length == 0) {
			console.log("No tokens found. len: ", tokens.length);
			setAssetsLoading(false);
			return;
		}

		const balances = await accountTokenService.getBalances();
		console.log("balances by accountTokenService.getBalances: ", balances);

		const _assets: Asset[] = [];
		for (const token of tokens) {
			const { price, change, changeAmount, logo } =
				ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS];

			const asset: Asset = {
				address: token.address,
				symbol: token.symbol,
				name: token.name,

				price,
				change,
				changeAmount,
				logo,

				balance:
					Number(balances[token.address].privateBalance) +
					Number(balances[token.address].publicBalance),
				publicBalance: Number(balances[token.address].publicBalance),
				privateBalance: Number(balances[token.address].privateBalance),
			};
			_assets.push(asset);
		}

		setAssets(_assets);
		setAssetsLoading(false);
	};

	useEffect(() => {
		getAssets();
	}, [accountTokenService]);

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

		setBalanceValue({ totalCryptoUSD, totalPublicUSD, totalPrivateUSD });
	}, [assets]);

	const handleFaucet = async () => {
		setIsFaucetLoading(true);
		await accountTokenService.deployAndFaucet();
		setIsFaucetLoading(false);
		await getAssets();
	};

	const getFaucet = async () => {
		const tokens = accountTokenService.accountStorage.getTokens();
		if (tokens.length == 0) return;
		setIsFaucetLoading(true);

		const amounts = ["3", "1000", "2000"];
		for (let i = 0; i < tokens.length; i++) {
			await accountTokenService.getFaucet(tokens[i], amounts[i]);
		}
		setIsFaucetLoading(false);
		await getAssets();
	};

	return (
		<>
			<div>
				<div className="mb-4">
					{balanceValue && (
						<div className="flex items-center justify-between">
							<div>
								<h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
									Balance ${balanceValue.totalCryptoUSD.toFixed(2)}
								</h2>
								<p className="text-sm text-gray-600 dark:text-gray-400">
									Public: ${balanceValue.totalPublicUSD.toFixed(2)} | Private: $
									{balanceValue.totalPrivateUSD.toFixed(2)}
								</p>
							</div>
							<div className="flex items-center gap-2 ">
								<div className="group relative">
									<button
										onClick={() => getAssets()}
										className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
									>
										{assetsLoading ? (
											<Loader2 className="w-4 h-4 animate-spin" />
										) : (
											<RefreshCcw
												className="w-4 h-4"
												onClick={async () => await getAssets()}
											/>
										)}
									</button>
									<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
										Refresh
									</span>
								</div>

								<div className="group relative">
									<button
										onClick={() => getFaucet()}
										className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
									>
										{isFaucetLoading ? (
											<Loader2 className="w-4 h-4 animate-spin" />
										) : (
											<GlassWater className="w-4 h-4" />
										)}
									</button>
									<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
										Get Faucet
									</span>
								</div>
							</div>
						</div>
					)}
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
					{!assets && !assetsLoading && (
						<div className="py-5 items-center text-center space-y-4">
							{!isFaucetLoading ? (
								<>
									<h2 className="text-gray-800 dark:text-gray-200">
										No assets found
									</h2>
									<button
										onClick={() => handleFaucet()}
										className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
									>
										Faucet
									</button>
								</>
							) : (
								<>
									<h2 className="text-gray-800 dark:text-gray-200">
										Deploying, minting, and sending tokens...
									</h2>
									<Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
								</>
							)}
						</div>
					)}

					{assetsLoading && (
						<div className="py-5 items-center text-center space-y-4">
							<h2 className="text-gray-800 dark:text-gray-200">
								Loading assets...
							</h2>
							<Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
						</div>
					)}
				</div>
			</div>
		</>
	);
}

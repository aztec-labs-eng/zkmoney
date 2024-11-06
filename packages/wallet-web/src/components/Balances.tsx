import { assets } from "./AssetDetails";

type BalanceProps = {
	assets: typeof assets;
	setSelectedAsset: (asset: (typeof assets)[0] | undefined) => void;
};

export function Balance({ assets, setSelectedAsset }: BalanceProps) {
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

	return (
		<>
			<div>
				<div className="mb-4">
					<h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
						Balance ${totalCryptoUSD.toFixed(2)}
					</h2>
					<p className="text-sm text-gray-600 dark:text-gray-400">
						Public: ${totalPublicUSD.toFixed(2)} | Private: $
						{totalPrivateUSD.toFixed(2)}
					</p>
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
							{assets.map((asset, index) => (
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
											className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
										>
											Manage
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</>
	);
}

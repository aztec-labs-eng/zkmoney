import { ChevronDownIcon } from "lucide-react";

const transactions = [
	{
		id: 1,
		type: "sent",
		to: "0x5bcf...2bc4",
		value: -27.55,
		crypto: { amount: 0.0106, symbol: "ETH" },
		date: "Oct 22, 2024, 03:47 PM",
		icon: "🔷",
	},
	{
		id: 2,
		type: "sent",
		to: "0x6740...700f",
		value: -284.72,
		crypto: { amount: 284.76, symbol: "DAI" },
		date: "Oct 16, 2024, 07:17 PM",
	},
	{
		id: 3,
		type: "received_nft",
		from: "poolether.net",
		value: "1 NFT",
		crypto: { amount: 1, symbol: "NFT" },
		date: "Oct 04, 2024, 07:52 AM",
	},
	{
		id: 4,
		type: "received",
		from: "0xd152...2150",
		value: 2500,
		crypto: { amount: 2500, symbol: "USDC" },
		date: "Aug 10, 2024, 10:41 AM",
	},
];

export function Transactions() {
	return (
		<div className="dark:bg-gray-900 dark:text-gray-100">
			<div className="flex justify-between items-center mb-6">
				<h3 className="text-lg font-medium text-gray-800 dark:text-gray-200">
					Transactions
				</h3>
				<div className="flex items-center gap-4">
					<button className="px-3 py-1 text-sm font-medium text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 rounded-md hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors">
						Value <ChevronDownIcon className="inline-block w-4 h-4 ml-1" />
					</button>
					<button className="px-3 py-1 text-sm font-medium text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 rounded-md hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors">
						Date <ChevronDownIcon className="inline-block w-4 h-4 ml-1" />
					</button>
				</div>
			</div>

			<div className="space-y-4">
				{transactions.map((tx) => (
					<div
						key={tx.id}
						className="flex items-center justify-between py-2 border-b border-gray-200 dark:border-gray-700 last:border-0"
					>
						<div className="flex items-center gap-4">
							<div>
								<div className="font-medium text-gray-800 dark:text-gray-200">
									{tx.type.charAt(0).toUpperCase() + tx.type.slice(1)}
								</div>
								<div className="text-sm text-gray-600 dark:text-gray-400">
									{tx.to ? `To ${tx.to}` : `From ${tx.from}`}
								</div>
							</div>
						</div>
						<div className="text-right">
							<div className="font-medium text-gray-800 dark:text-gray-200">
								{typeof tx.value === "number"
									? `$${Math.abs(tx.value).toFixed(2)}`
									: tx.value}
							</div>
							<div className="text-sm text-gray-600 dark:text-gray-400">
								{tx.crypto.amount} {tx.crypto.symbol}
							</div>
						</div>
						<div className="text-sm text-gray-600 dark:text-gray-400 min-w-[180px] text-right">
							{tx.date}
						</div>
					</div>
				))}
			</div>
		</div>
	);
}

import { useState } from "react";
import { useAccount } from "src/hooks/useAccount";
import { Account } from "./Account";
import { Balance } from "./Balances";
import { Transactions } from "./Transactions";
import { useAsset } from "src/hooks/useAsset";

export function Main({
	accountHook,
	assetHook,
}: {
	accountHook: ReturnType<typeof useAccount>;
	assetHook: ReturnType<typeof useAsset>;
}) {
	const [activeTab, setActiveTab] = useState("balance");

	return (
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
					{activeTab === "balance" && assetHook.accountTokenService && (
						<Balance
							accountTokenService={assetHook.accountTokenService}
							assetHook={assetHook}
						/>
					)}

					{activeTab === "transactions" && accountHook.transactionService && (
						<Transactions transactionService={accountHook.transactionService} />
					)}
				</div>
			</div>
		</>
	);
}

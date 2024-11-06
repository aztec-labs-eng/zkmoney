import { ArrowDownIcon, CopyIcon } from "lucide-react";
import { ArrowUpIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { img, ethLogo, daiLogo, usdcLogo } from "../assets";
import { shortenAddress } from "src/utils";
// import { TokenContract } from "@aztec/noir-contracts.js/Token";
// import { AztecAddress } from "@aztec/circuits.js";

// Asset data
export const assets = [
	{
		name: "Ethereum",
		symbol: "ETH",
		address:
			"0x1be76c4cb991a0a8d372ee2a53f8f72db8bed356436db954fa774eac8cd23881",
		balance: 2.75377,
		publicBalance: 1.5,
		privateBalance: 1.25377,
		price: 2451.77,
		change: 1.34,
		changeAmount: 164.64,
		logo: ethLogo,
	},
	{
		name: "Dai Stablecoin",
		symbol: "DAI",
		address: "0x0000000000000000000000000000000000000000",
		balance: 620.49,
		publicBalance: 300.0,
		privateBalance: 320.49,
		price: 1.0,
		change: 0.02,
		changeAmount: 0.12,
		logo: daiLogo,
	},
	{
		name: "USD Coin",
		symbol: "USDC",
		address: "0x0000000000000000000000000000000000000000",
		balance: 1000.12,
		publicBalance: 820.0,
		privateBalance: 180.12,
		price: 1.0,
		change: 0.01,
		changeAmount: 0.1,
		logo: usdcLogo,
	},
];

export function AssetDetails({
	walletAddress,
	initialAsset,
	action,
	onClose,
}: {
	walletAddress: string;
	action: string | undefined;
	initialAsset: (typeof assets)[0] | undefined;
	onClose: () => void;
}) {
	const [asset, setAsset] = useState(initialAsset);
	const [selectedMethod, setSelectedMethod] = useState(action ?? "");
	const [sendType, setSendType] = useState<"public" | "private" | null>(
		"private"
	);
	const [address, setAddress] = useState("");
	const [amount, setAmount] = useState("");

	const handleMethodSelect = (method: string) => {
		setSelectedMethod(method === selectedMethod ? "" : method);
		setAddress("");
		setAmount("");
	};

	const handleConfirm = async () => {
		console.log("confirm");

		if (!asset) return;
		if (!address) return;
		if (!amount) return;

		switch (selectedMethod) {
			case "send":
				if (sendType === "public") {
					console.log("send public");
					const TOKEN_ADDRESS =
						"0x1be76c4cb991a0a8d372ee2a53f8f72db8bed356436db954fa774eac8cd23881";
					// const tokenContract = await TokenContract.at(
					// 	AztecAddress.fromString(TOKEN_ADDRESS),
					// 	account
					// );
					// console.log("sending tokne");

					// const txHash = await tokenContract
					// 	.withWallet(account)
					// 	.methods.transfer_public(
					// 		account.getAddress(),
					// 		accs[1].getAddress(),
					// 		1,
					// 		0
					// 	)
					// 	.send()
					// 	.wait();
				} else {
					console.log("send private");
				}
				break;
			case "shield":
				console.log("shield");
				break;
			case "unshield":
				console.log("unshield");
				break;
		}
	};

	const renderMethodContent = () => {
		switch (selectedMethod) {
			case "send":
				return (
					<div className="space-y-4">
						<div className="flex gap-2">
							<button
								onClick={() => setSendType("public")}
								className={`flex-1 py-2 px-4 rounded-xl font-medium transition-colors ${
									sendType === "public"
										? "bg-blue-500 text-white"
										: "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
								}`}
							>
								Public
							</button>
							<button
								onClick={() => setSendType("private")}
								className={`flex-1 py-2 px-4 rounded-xl font-medium transition-colors ${
									sendType === "private"
										? "bg-blue-500 text-white"
										: "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
								}`}
							>
								Private
							</button>
						</div>
						<input
							type="text"
							placeholder="Recipient Address"
							value={address}
							onChange={(e) => setAddress(e.target.value)}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
						<input
							type="number"
							placeholder="Amount"
							value={amount}
							onChange={(e) => setAmount(e.target.value)}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
					</div>
				);
			case "receive":
				return (
					<div className="space-y-4">
						<div className="flex items-center justify-between p-2 bg-gray-100 dark:bg-gray-700 rounded-md">
							<span className="text-sm text-gray-600 dark:text-gray-300">
								{shortenAddress(walletAddress)}
							</span>
							<button
								onClick={() => navigator.clipboard.writeText(walletAddress)}
								className="text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300"
							>
								<CopyIcon className="w-5 h-5" />
							</button>
						</div>
						<div className="flex justify-center">
							<img src={img} alt="QR Code" className="w-4/5" />
						</div>
					</div>
				);
			case "shield":
				return (
					<div className="space-y-4">
						<input
							type="number"
							placeholder="Amount"
							value={amount}
							onChange={(e) => setAmount(e.target.value)}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
					</div>
				);
			case "unshield":
				return (
					<div className="space-y-4">
						<input
							type="text"
							placeholder="Address"
							value={address}
							onChange={(e) => setAddress(e.target.value)}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
						<input
							type="number"
							placeholder="Amount"
							value={amount}
							onChange={(e) => setAmount(e.target.value)}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
					</div>
				);
			default:
				return null;
		}
	};

	if (!asset) {
		return (
			// <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
			// 	<div className="h-full flex flex-col p-6">
			// 		<div className="flex justify-between items-center mb-6">
			// 			<h2 className="text-xl font-semibold text-gray-900">
			// 				Select an Asset
			// 			</h2>
			// 			<button
			// 				onClick={onClose}
			// 				className="text-gray-500 hover:text-gray-700 transition-colors"
			// 				aria-label="Close"
			// 			>
			// 				<XIcon className="w-6 h-6" />
			// 			</button>
			// 		</div>
			// 		<div className="space-y-4">
			// 			{assets.map((a) => (
			// 				<button
			// 					key={a.symbol}
			// 					onClick={() => setAsset(a)}
			// 					className="w-full p-4 bg-gray-100 rounded-xl hover:bg-gray-200 transition-colors"
			// 				>
			// 					<div className="flex items-center justify-between">
			// 						<span className="text-lg font-medium">{a.name}</span>
			// 						<span className="text-gray-600">
			// 							{a.balance} {a.symbol}
			// 						</span>
			// 					</div>
			// 				</button>
			// 			))}
			// 		</div>
			// 	</div>
			// </div>
			<div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
				<div className="h-full flex flex-col p-6">
					<div className="flex justify-between items-center mb-6">
						<h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
							Select an Asset
						</h2>
						<button
							onClick={onClose}
							className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
							aria-label="Close"
						>
							<XIcon className="w-6 h-6" />
						</button>
					</div>
					<div className="space-y-4">
						{assets.map((a) => (
							<button
								key={a.symbol}
								onClick={() => setAsset(a)}
								className="w-full p-4 bg-gray-100 dark:bg-gray-700 rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
							>
								<div className="flex items-center justify-between">
									<span className="text-lg font-medium text-gray-900 dark:text-gray-100">
										{a.name}
									</span>
									<span className="text-gray-600 dark:text-gray-300">
										{a.balance} {a.symbol}
									</span>
								</div>
							</button>
						))}
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
			<div className="h-full flex flex-col p-6">
				<div className="flex justify-between items-center mb-6">
					<div className="flex items-center gap-2">
						<span className="text-xl">
							<img src={asset.logo} alt="logo" className="w-6 h-6" />
						</span>
						<h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mr-10">
							{asset.name}
						</h2>
					</div>
					<button
						onClick={onClose}
						className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
						aria-label="Close"
					>
						<XIcon className="w-6 h-6" />
					</button>
				</div>

				<div className="space-y-1 mb-6">
					<div className="text-3xl font-bold text-gray-900 dark:text-gray-100">
						${asset.price.toFixed(2)}
					</div>
					<div
						className={`text-sm ${
							asset.change >= 0
								? "text-green-500 dark:text-green-400"
								: "text-red-500 dark:text-red-400"
						} flex items-center`}
					>
						{asset.change >= 0 ? (
							<ArrowUpIcon className="w-4 h-4 mr-1" />
						) : (
							<ArrowDownIcon className="w-4 h-4 mr-1" />
						)}
						${asset.changeAmount.toFixed(2)} ({asset.change.toFixed(2)}%)
					</div>
				</div>

				<div className="flex flex-wrap gap-2 mb-6">
					<button
						onClick={() => handleMethodSelect("send")}
						className={`flex-1 py-2 px-4 rounded-xl font-medium transition-colors ${
							selectedMethod === "send"
								? "bg-blue-500 text-white"
								: "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
						}`}
					>
						Send
					</button>
					<button
						onClick={() => handleMethodSelect("shield")}
						className={`flex-1 py-2 px-4 rounded-xl font-medium transition-colors ${
							selectedMethod === "shield"
								? "bg-blue-500 text-white"
								: "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
						}`}
					>
						Shield
					</button>
					<button
						onClick={() => handleMethodSelect("unshield")}
						className={`flex-1 py-2 px-4 rounded-xl font-medium transition-colors ${
							selectedMethod === "unshield"
								? "bg-blue-500 text-white"
								: "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
						}`}
					>
						Unshield
					</button>
					<button
						onClick={() => handleMethodSelect("receive")}
						className={`flex-1 py-2 px-4 rounded-xl font-medium transition-colors ${
							selectedMethod === "receive"
								? "bg-blue-500 text-white"
								: "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
						}`}
					>
						Receive
					</button>
				</div>

				<div className="border-t border-gray-200 dark:border-gray-700 pt-4">
					{renderMethodContent()}
				</div>

				<div className="mt-auto">
					{selectedMethod && selectedMethod !== "receive" && (
						<div className="flex justify-end gap-2 mb-4">
							<button
								onClick={() => handleMethodSelect("")}
								className="flex-1 py-2 px-4 bg-gray-100 dark:bg-gray-700 rounded-xl font-medium text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
							>
								Back
							</button>
							<button
								onClick={handleConfirm}
								className="flex-1 py-2 px-4 bg-blue-500 rounded-xl font-medium text-white hover:bg-blue-600 transition-colors"
							>
								Confirm
							</button>
						</div>
					)}
					<div className="border-t border-gray-200 dark:border-gray-700 pt-4">
						<div className="flex justify-between items-center">
							<div className="text-sm text-gray-600 dark:text-gray-400">
								Balance
							</div>
							<div className="text-sm text-gray-900 dark:text-gray-100">
								${(asset.balance * asset.price).toFixed(2)}
							</div>
						</div>
						<div className="flex justify-between items-center mt-1">
							<div className="text-xs text-gray-500 dark:text-gray-400">
								Public
							</div>
							<div className="text-xs text-gray-500 dark:text-gray-400">
								${(asset.publicBalance * asset.price).toFixed(2)}
							</div>
						</div>
						<div className="flex justify-between items-center">
							<div className="text-xs text-gray-500 dark:text-gray-400">
								Private
							</div>
							<div className="text-xs text-gray-500 dark:text-gray-400">
								${(asset.privateBalance * asset.price).toFixed(2)}
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

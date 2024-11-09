"use client";

import { useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, CopyIcon, XIcon } from "lucide-react";
import { img } from "../assets";
import { shortenAddress } from "src/utils";
import { KernelAccountWalletWithKey } from "src/backend";
import { useSendToken } from "src/hooks/useSendToken";

export type Asset = {
	name: string;
	symbol: string;
	address: string;
	balance: number;
	publicBalance: number;
	privateBalance: number;
	price: number;
	change: number;
	changeAmount: number;
	logo: string;
};

export function AssetDetails({
	wallet,
	assets,
	initialAsset,
	action,
	onClose,
}: {
	wallet: KernelAccountWalletWithKey | undefined;
	assets: Asset[];
	initialAsset: Asset | undefined;
	action: string | undefined;
	onClose: () => void;
}) {
	const {
		sendTxHash,
		isLoading,
		error,
		sendToken,
		shieldToken,
		unshieldToken,
	} = useSendToken();
	const [asset, setAsset] = useState(initialAsset);
	const [selectedMethod, setSelectedMethod] = useState(action ?? "");
	const [sendType, setSendType] = useState<"public" | "private">("public");
	const [recipient, setRecipient] = useState("");
	const [amount, setAmount] = useState<string>("");

	const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const value = e.target.value;
		if (value === "" || /^\d*\.?\d*$/.test(value)) {
			setAmount(value);
		}
	};

	const handleMethodSelect = (method: string) => {
		setSelectedMethod(method === selectedMethod ? "" : method);
		setRecipient("");
		setAmount("");
	};

	const handleConfirm = async () => {
		if (!asset || !recipient || !amount || !wallet) return;

		switch (selectedMethod) {
			case "send":
				await sendToken(
					wallet,
					asset.address,
					recipient,
					Number(amount),
					sendType === "public"
				);
				break;
			case "shield":
				await shieldToken(wallet, asset.address, recipient, Number(amount));
				break;
			case "unshield":
				await unshieldToken(wallet, asset.address, recipient, Number(amount));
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
							value={recipient}
							onChange={(e) => setRecipient(e.target.value)}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
						<input
							type="text"
							placeholder="Amount"
							value={amount}
							onChange={handleAmountChange}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
					</div>
				);
			case "receive":
				return (
					<div className="space-y-4">
						<div className="flex items-center justify-between p-2 bg-gray-100 dark:bg-gray-700 rounded-md">
							<span className="text-sm text-gray-600 dark:text-gray-300">
								{wallet && shortenAddress(wallet.getAddress().toString())}
							</span>
							<button
								onClick={() =>
									navigator.clipboard.writeText(
										wallet ? wallet.getAddress().toString() : ""
									)
								}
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
			case "unshield":
				return (
					<div className="space-y-4">
						{selectedMethod === "unshield" && (
							<input
								type="text"
								placeholder="Address"
								value={recipient}
								onChange={(e) => setRecipient(e.target.value)}
								className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
							/>
						)}
						<input
							type="text"
							inputMode="decimal"
							placeholder="Amount"
							value={amount}
							onChange={handleAmountChange}
							className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
						/>
					</div>
				);
			default:
				return null;
		}
	};

	if (assets.length === 0) {
		return (
			<div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
				<div className="h-full flex flex-col p-6">
					<div className="flex justify-between items-center mb-6">
						<h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
							Asset Details
						</h2>
						<button
							onClick={onClose}
							className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
							aria-label="Close"
						>
							<XIcon className="w-6 h-6" />
						</button>
					</div>
					<div className="flex-1 flex items-center justify-center">
						<p className="text-gray-500 dark:text-gray-400 text-lg">
							No Asset Found
						</p>
					</div>
				</div>
			</div>
		);
	}

	if (!asset) {
		return (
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
						<h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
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
						<>
							<div className="flex justify-end gap-2 mb-4">
								<button
									onClick={() => handleMethodSelect("")}
									className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
											isLoading
												? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
												: "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
										}
                  `}
								>
									Back
								</button>
								<button
									onClick={handleConfirm}
									className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
											isLoading
												? "bg-blue-300 cursor-not-allowed"
												: "bg-blue-500 hover:bg-blue-600"
										}
                  `}
								>
									Confirm
								</button>
							</div>
							{sendTxHash && (
								<div className="my-2 text-sm text-center text-gray-500 dark:text-gray-400">
									Tx Hash:{" "}
									<span className="underline">
										{shortenAddress("0x" + sendTxHash)}
									</span>
								</div>
							)}
							{error && (
								<div className="my-2 text-sm text-center text-red-500 dark:text-red-400">
									{error}
								</div>
							)}
						</>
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

import { useState, useEffect } from "react";
import { CompleteAddress } from "@aztec/circuits.js";
import { AccountStorage } from "src/backend";
import { shortenAddress } from "src/utils";

type AccountSwitchProps = {
	opened: boolean;
	onClose: () => void;
	onAccountChange: (index: number) => void;
};

export function AccountSwitch({
	opened,
	onClose,
	onAccountChange,
}: AccountSwitchProps) {
	const [addresses, setAddresses] = useState<string[]>([]);
	const [currentIndex, setCurrentIndex] = useState<number | null>(null);

	useEffect(() => {
		const accountStorage = new AccountStorage();
		const loadedAccounts = accountStorage.getAccounts();
		const addresses = loadedAccounts.map((acc) =>
			CompleteAddress.fromString(acc.address.toString()).toString()
		);
		console.log("addresses in AccountSwitch: ", addresses);
		setAddresses(addresses);
		const index = accountStorage.getcurrentIndex();
		console.log("index in AccountSwitch: ", index);
		setCurrentIndex(index);
	}, [opened]);

	const handleCheckboxChange = (index: number) => {
		if (index === currentIndex) return;
		onAccountChange(index);
		onClose();
	};

	if (!opened) return null;

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
			<div className="w-full max-w-md rounded-lg bg-white dark:bg-gray-800 p-6 shadow-xl">
				<div className="flex justify-between items-center mb-4">
					<h2 className="text-xl font-bold text-gray-900 dark:text-white">
						Switch Account
					</h2>
					<button
						onClick={onClose}
						className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none"
					>
						<svg
							className="w-6 h-6"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
						>
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								strokeWidth={2}
								d="M6 18L18 6M6 6l12 12"
							/>
						</svg>
					</button>
				</div>
				{addresses.length === 0 ? (
					<p className="text-gray-500 dark:text-gray-400">
						No accounts available.
					</p>
				) : (
					<div className="space-y-2">
						{addresses.map((address, index) => (
							<label
								key={address}
								className={`flex items-center space-x-3 p-2 rounded ${
									index === currentIndex
										? "bg-gray-200 dark:bg-gray-700"
										: "hover:bg-gray-100 dark:hover:bg-gray-700"
								}`}
							>
								<input
									type="checkbox"
									checked={index === currentIndex}
									disabled={index === currentIndex}
									onChange={() => handleCheckboxChange(index)}
									className="form-checkbox h-5 w-5 text-blue-600 dark:text-blue-400 transition duration-150 ease-in-out"
								/>
								<span
									className={`${
										index === currentIndex ? "opacity-80" : ""
									} text-gray-900 dark:text-gray-100`}
								>
									{shortenAddress(address)}
								</span>
							</label>
						))}
					</div>
				)}
			</div>
		</div>
	);

	// return (
	// 	<div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
	// 		<div
	// 			className={`w-full max-w-md rounded-lg ${"bg-gray-800 text-white"} p-6 shadow-xl`}
	// 		>
	// 			<div className="flex justify-between items-center mb-4">
	// 				<h2 className="text-xl font-bold">Switch Account</h2>
	// 				<button
	// 					onClick={onClose}
	// 					className="text-gray-500 hover:text-gray-700 focus:outline-none"
	// 				>
	// 					<svg
	// 						className="w-6 h-6"
	// 						fill="none"
	// 						viewBox="0 0 24 24"
	// 						stroke="currentColor"
	// 					>
	// 						<path
	// 							strokeLinecap="round"
	// 							strokeLinejoin="round"
	// 							strokeWidth={2}
	// 							d="M6 18L18 6M6 6l12 12"
	// 						/>
	// 					</svg>
	// 				</button>
	// 			</div>
	// 			{addresses.length === 0 ? (
	// 				<p className="text-gray-500">No accounts available.</p>
	// 			) : (
	// 				<div className="space-y-2">
	// 					{addresses.map((address, index) => (
	// 						<label
	// 							key={address}
	// 							className={`flex items-center space-x-3 p-2 rounded ${
	// 								index === currentIndex
	// 									? "bg-gray-200 dark:bg-gray-700"
	// 									: "hover:bg-gray-100 dark:hover:bg-gray-700"
	// 							}`}
	// 						>
	// 							<input
	// 								type="checkbox"
	// 								checked={index === currentIndex}
	// 								disabled={index === currentIndex}
	// 								onChange={() => handleCheckboxChange(index)}
	// 								className="form-checkbox h-5 w-5 text-blue-600 transition duration-150 ease-in-out"
	// 							/>
	// 							<span
	// 								className={`${index === currentIndex ? "opacity-80" : ""}`}
	// 							>
	// 								{shortenAddress(address)}
	// 							</span>
	// 						</label>
	// 					))}
	// 				</div>
	// 			)}
	// 		</div>
	// 	</div>
	// );
}

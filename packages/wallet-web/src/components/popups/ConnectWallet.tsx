import { useEffect, useState } from "react";
import { CompleteAddress } from "@aztec/circuits.js";
import {
	RpcQueueRequest,
	AccountStorage,
	RequestAccountsParams,
} from "src/backend";
import { shortenAddress } from "src/utils";

type ConnectWalletProps = {
	isDarkTheme: boolean;
	currentRequest: RpcQueueRequest;
	accountStorage: AccountStorage;
	onConfirm: (extraParams: RequestAccountsParams) => void;
	onReject: () => void;
};

export function ConnectWallet(props: ConnectWalletProps) {
	const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
	console.log("selectedIndex in ConnectWallet: ", selectedIndex);
	const [accounts, setAccounts] = useState<
		| {
				id: number;
				address: string;
		  }[]
		| null
	>(null);

	useEffect(() => {
		const accountAddrs = props.accountStorage
			.getAccounts()
			.map((acc, index) => ({
				id: index,
				address: CompleteAddress.fromString(
					acc.address.toString()
				).address.toString(),
			}));
		setAccounts(accountAddrs);
		const index = props.accountStorage.getcurrentIndex();
		console.log("index in AccountSwitch: ", index);
		setSelectedIndex(index);
	}, [props]);

	const handleSelect = (id: number) => {
		setSelectedIndex(id);
	};

	const handleConfirm = () => {
		console.log("handleConfirm...");
		console.log("selectedIndex: ", selectedIndex);

		// TODO: this doesn't make any effect on wallet side.
		// should be reflected as soon as. no idea how yet.
		props.accountStorage.setCurrentIndex(selectedIndex);
		props.onConfirm({
			index: selectedIndex,
		});
	};

	const handleReject = () => {
		props.onReject();
	};
	return (
		<div
			className={`p-6 rounded-lg shadow-lg ${
				// isDarkTheme ? "bg-gray-800 text-white" : "bg-white text-gray-800"
				"bg-white text-gray-800"
			}`}
		>
			<div className="flex flex-col items-center space-y-8 mb-8">
				<h1 className="text-3xl font-bold">Obsidion Wallet</h1>
				<h2 className="text-2xl">Select accounts and confirm connection</h2>
				<div className="bg-white p-6 rounded-lg shadow-md w-full max-w-md">
					{accounts && accounts.length > 0 && (
						<div className="space-y-4">
							{accounts.map((account) => (
								<div key={account.id} className="flex items-center">
									<input
										type="checkbox"
										id={`account-${account.id}`}
										checked={account.id === selectedIndex}
										onChange={() => setSelectedIndex(account.id)}
										className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
									/>
									<label
										htmlFor={`account-${account.id}`}
										className={`ml-2 text-sm font-medium ${
											account.id === selectedIndex
												? "text-gray-900"
												: "text-gray-600"
										}`}
									>
										{shortenAddress(account.address)}
									</label>
								</div>
							))}
						</div>
					)}
				</div>
			</div>

			<div className="absolute bottom-0 left-0 right-0 px-12 pb-5 flex justify-between w-full">
				<button
					onClick={props.onReject}
					className="px-6 py-3 text-lg font-semibold text-white bg-red-500 rounded-lg hover:bg-red-600 transition-colors duration-300"
				>
					Reject
				</button>
				<button
					onClick={() => {
						props.accountStorage.setCurrentIndex(selectedIndex);
						props.onConfirm({ index: selectedIndex });
					}}
					className="px-6 py-3 text-lg font-semibold text-white bg-blue-500 rounded-lg hover:bg-blue-600 transition-colors duration-300"
				>
					Confirm
				</button>
			</div>
		</div>
	);
}

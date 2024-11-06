type ConfirmTxProps = {
	isDarkTheme: boolean;
	onConfirm: () => void;
	onReject: () => void;
	// display info
};
export function ConfirmTx({
	isDarkTheme,
	onConfirm,
	onReject,
}: ConfirmTxProps) {
	return (
		<div
			className={`p-6 rounded-lg shadow-lg ${
				isDarkTheme ? "bg-gray-800 text-white" : "bg-white text-gray-800"
			}`}
		>
			<div className="flex flex-col items-center space-y-8 mb-16">
				<h1 className="text-3xl font-bold">Obsidion Wallet</h1>
				<h2 className="text-2xl">Confirm transaction</h2>
			</div>

			<div className="absolute bottom-0 left-0 right-0 px-12 pb-5 flex justify-between w-full">
				<button
					onClick={onReject}
					className="px-6 py-3 text-lg font-semibold text-white bg-red-500 rounded-lg hover:bg-red-600 transition-colors duration-300"
				>
					Reject
				</button>
				<button
					onClick={onConfirm}
					className="px-6 py-3 text-lg font-semibold text-white bg-blue-500 rounded-lg hover:bg-blue-600 transition-colors duration-300"
				>
					Confirm
				</button>
			</div>
		</div>
	);
}

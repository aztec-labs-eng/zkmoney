type ConfirmTxProps = {
	onConfirm: () => void;
	onReject: () => void;
	// display info
};
export function ConfirmTx({ onConfirm, onReject }: ConfirmTxProps) {
	return (
		<div className="min-h-[540px] relative bg-gradient-to-b from-purple-100 to-purple-200 rounded-lg shadow-xl p-8">
			<div className="flex flex-col items-center space-y-6">
				<div className="flex items-center space-x-2">
					<img
						src="https://hebbkx1anhila5yf.public.blob.vercel-storage.com/2024-11-06%2013.05.42.jpg-FnAvan1o6MedvqWowXIOl1Q2JgZwrM.jpeg"
						alt="Obsidion Logo"
						className="md:hidden w-10 h-10"
					/>
					<h1 className="text-4xl font-normal text-gray-800">
						Obsidion Wallet
					</h1>
				</div>
				<h2 className="text-2xl">Confirm transaction</h2>
			</div>

			<div className="absolute bottom-8 left-8 right-8 flex justify-between">
				<button
					onClick={onReject}
					className="px-12 py-3 text-lg font-normal text-white bg-red-500 rounded-lg hover:bg-red-600 transition-colors duration-300 shadow-lg"
				>
					Reject
				</button>
				<button
					onClick={onConfirm}
					className="px-12 py-3 text-lg font-normal text-white bg-blue-500 rounded-lg hover:bg-blue-600 transition-colors duration-300 shadow-lg"
				>
					Confirm
				</button>
			</div>
		</div>
	);
}

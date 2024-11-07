import { useEffect, useState } from "react";
import {
	CopyCheckIcon,
	PlusCircle,
	Loader2,
	Trash,
	ArrowUpDown,
} from "lucide-react";
import { KernelAccountWalletWithKey } from "src/backend";
import { Web3Auth } from "@web3auth/modal";
import { IProvider } from "@web3auth/base";
import { AccountSwitch } from "./modals/AccountSwitch";
import { shortenAddress } from "src/utils/shortenAddr";

type Account = {
	name: string;
	address: string;
	accountType: string;
};

export function Account({
	web3Auth,
	provider,
	kernelAccount,
	accountSwitchModalOpen,
	handleCreateAccount,
	handleWeb3AuthLogin,
	handleAccountChange,
	setAccountSwitchModalOpen,
	createAccount,
}: {
	web3Auth: Web3Auth | null;
	provider: IProvider | null;
	kernelAccount: KernelAccountWalletWithKey | undefined;
	accountSwitchModalOpen: boolean;
	handleCreateAccount: () => Promise<void>;
	handleWeb3AuthLogin: () => Promise<void>;
	handleAccountChange: (index: number) => void;
	setAccountSwitchModalOpen: (isOpen: boolean) => void;
	createAccount: () => Promise<void>;
}) {
	const [account, setAccount] = useState<Account | null>(null);
	const [copySuccess, setCopySuccess] = useState(false);
	const [isLoading, setIsLoading] = useState(false);

	console.log("account: ", account?.address);
	console.log("kernelAccount: ", kernelAccount?.getAddress().toString());

	// Function to handle copying the address
	const copyAddress = () => {
		if (!account) return;
		navigator.clipboard.writeText(account.address).then(() => {
			setCopySuccess(true);
			setTimeout(() => setCopySuccess(false), 2000);
		});
	};

	useEffect(() => {
		if (kernelAccount) {
			console.log("kernelAccount: ", kernelAccount);
			setAccount({
				name: "Alice",
				address: kernelAccount.getAddress().toString(),
				accountType: "Touch ID",
			});
		}
	}, [accountSwitchModalOpen, kernelAccount]);

	const handleAddAccount = async () => {
		console.log("add account");
		setIsLoading(true);
		try {
			await createAccount();
		} catch (error) {
			console.error("Error creating account:", error);
		} finally {
			setIsLoading(false);
		}
	};

	return (
		<div className="bg-white dark:bg-gray-900 rounded-lg shadow-md p-6 mb-6">
			<div className="flex justify-between items-start">
				<h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
					Account
				</h2>
				<div className="flex items-center space-x-2">
					<div className="group relative">
						<button
							className="p-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-200"
							aria-label="Add Account"
							onClick={handleAddAccount}
							disabled={isLoading}
						>
							{isLoading ? (
								<Loader2 className="w-5 h-5 animate-spin" />
							) : (
								<PlusCircle className="w-5 h-5" />
							)}
						</button>
						<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
							Add Account
						</span>
					</div>
					<div className="group relative">
						<button
							className="p-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
							aria-label="Remove Account"
						>
							<Trash className="w-5 h-5" />
						</button>
						<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
							Remove Account
						</span>
					</div>
					<div className="group relative">
						<button
							className="p-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
							aria-label="Switch Account"
							onClick={() => setAccountSwitchModalOpen(true)}
						>
							<ArrowUpDown className="w-5 h-5" />
						</button>
						<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
							Switch Account
						</span>
					</div>
				</div>
			</div>
			<div className="mt-3">
				{web3Auth && !provider ? (
					<button
						className="bg-blue-500 text-white px-4 py-2 rounded-md hover:bg-blue-600 transition-colors duration-200"
						onClick={handleWeb3AuthLogin}
					>
						Login
					</button>
				) : web3Auth && provider && !kernelAccount ? (
					<button
						className="bg-blue-500 text-white px-4 py-2 rounded-md hover:bg-blue-600 transition-colors duration-200"
						onClick={handleCreateAccount}
					>
						Create account
					</button>
				) : null}
				{account && (
					<>
						<p className="text-lg text-gray-800 dark:text-gray-200">
							Label: {account.name}
						</p>
						<div className="flex items-center">
							<p className="text-lg text-gray-800 dark:text-gray-200 break-all">
								Address: {shortenAddress(account.address)}
							</p>
							<button
								onClick={copyAddress}
								className="ml-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors duration-200"
								aria-label="Copy Address"
							>
								<CopyCheckIcon className="w-5 h-5 ml-2" />
							</button>
							{copySuccess && (
								<span className="ml-2 text-sm text-green-500 dark:text-green-400">
									Copied!
								</span>
							)}
						</div>
						<p className="text-lg text-gray-800 dark:text-gray-200">
							Signing Type: {account.accountType}
						</p>
					</>
				)}
				<AccountSwitch
					opened={accountSwitchModalOpen}
					onClose={() => setAccountSwitchModalOpen(false)}
					onAccountChange={handleAccountChange}
				/>
			</div>
		</div>
	);
}

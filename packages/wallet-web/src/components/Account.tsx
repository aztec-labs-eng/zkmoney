import { useEffect, useState } from "react";
import {
	CopyCheckIcon,
	PlusCircle,
	Trash,
	ArrowUpDown,
	Loader2,
	RefreshCcw,
	CopyIcon,
} from "lucide-react";
import { AccountSwitch } from "./modals/AccountSwitch";
import { shortenAddress } from "src/utils/shortenAddr";
import { useAccount } from "src/hooks/useAccount";
import { AccountCreate } from "./modals/AccountCreate";
import { SIGN_KEY_TYPE } from "src/backend/services/AccountStorage";

type Account = {
	name: string;
	address: string;
	accountType: string;
};

export function Account({
	accountHook,
}: {
	accountHook: ReturnType<typeof useAccount>;
}) {
	const [account, setAccount] = useState<Account | null>(null);
	const [copySuccess, setCopySuccess] = useState(false);
	const [modalOpen, setModalOpen] = useState<boolean>(false);
	const [accountCreateModalOpen, setAccountCreateModalOpen] =
		useState<boolean>(false);

	console.log("account: ", account?.address);
	console.log(
		"kernelAccount: ",
		accountHook.kernelAccount?.getAddress().toString()
	);

	useEffect(() => {
		console.log("accountHook: ", accountHook);

		if (!accountHook.accountExists) {
			setAccountCreateModalOpen(true);
		}
	}, [accountHook.accountExists]);

	// Function to handle copying the address
	const copyAddress = () => {
		if (!account) return;
		navigator.clipboard.writeText(account.address).then(() => {
			setCopySuccess(true);
			setTimeout(() => setCopySuccess(false), 2000);
		});
	};

	useEffect(() => {
		if (accountHook.kernelAccount) {
			console.log("kernelAccount: ", accountHook.kernelAccount);
			const signingType =
				accountHook.kernelAccount.getSigningType() == SIGN_KEY_TYPE.WEB_AUTHN
					? "Touch ID"
					: "MultiSig";

			console.log("signingType: ", signingType);

			setAccount({
				name: accountHook.accountStorage.getAccountName(),
				address: accountHook.kernelAccount.getAddress().toString(),
				accountType: signingType,
			});
		}
	}, [modalOpen, accountHook.kernelAccount]);

	const handleAccountChange = (index: number) => {
		console.log("handleAccountChange...");
		console.log("index: ", index);
		accountHook.switchAccount(index);
		setModalOpen(false);
	};

	const handleAccountCreate = async (
		name: string,
		secretKeyType: string,
		signingKeyType: number,
		manualSecretKey?: string,
		owners?: { address: string; weight: number }[],
		threshold?: number
	) => {
		console.log("handleAccountCreate...");
		console.log("secretKeyType: ", secretKeyType);
		console.log("signingKeyType: ", signingKeyType);

		if (
			signingKeyType === SIGN_KEY_TYPE.MULTISIG &&
			secretKeyType === "Import"
		) {
			if (!owners || owners.length === 0 || !threshold) {
				console.warn(
					"At least one address and threshold is required for multisig accounts."
				);
				return;
			}
			await accountHook.createMultisigAccount(name, owners, threshold);
		} else if (signingKeyType === SIGN_KEY_TYPE.MULTISIG) {
			if (!owners || owners.length === 0 || !threshold) {
				console.warn(
					"At least one address, threshold and manual secret key is required for multisig accounts."
				);
				return;
			}
			await accountHook.createMultisigAccount(
				name,
				owners,
				threshold,
				manualSecretKey
			);
		} else if (secretKeyType === "Import") {
			if (!manualSecretKey) {
				console.warn("Manual secret key is required for import.");
				return;
			}
			await accountHook.createAccount(name, manualSecretKey);
		} else {
			await accountHook.createAccount(name);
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
							onClick={() => setAccountCreateModalOpen(true)}
						>
							<PlusCircle className="w-5 h-5" />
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
							onClick={() => setModalOpen(true)}
						>
							<ArrowUpDown className="w-5 h-5" />
						</button>
						<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
							Switch Account
						</span>
					</div>
					<div className="group relative">
						<button className="p-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200">
							<RefreshCcw
								className="w-5 h-5"
								onClick={async () => await accountHook.recoverSecretKey()}
							/>
						</button>
						<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
							Refresh
						</span>
					</div>
				</div>
			</div>
			<div className="mt-3">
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
								className="ml-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
								aria-label="Copy Address"
							>
								{copySuccess ? (
									<CopyCheckIcon className="w-5 h-5 ml-2 text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300" />
								) : (
									<CopyIcon className="w-5 h-5 ml-2" />
								)}
							</button>
						</div>
						<p className="text-lg text-gray-800 dark:text-gray-200">
							Signing Type: {account.accountType}
						</p>
					</>
				)}
				<AccountSwitch
					opened={modalOpen}
					onClose={() => setModalOpen(false)}
					onAccountChange={handleAccountChange}
				/>
				<AccountCreate
					opened={accountCreateModalOpen}
					onClose={() => setAccountCreateModalOpen(false)}
					onAccountCreate={handleAccountCreate}
				/>
			</div>
		</div>
	);
}

import { useEffect, useState } from "react";
import {
	PlusCircle,
	Trash,
	ArrowUpDown,
	RefreshCcw,
	ArrowDown,
	GlobeIcon,
	Shield,
} from "lucide-react";
import { AccountSwitch } from "./modals/AccountSwitch";
import { AccountCreate } from "./modals/AccountCreate";
import { CompleteAddress } from "@aztec/aztec.js";
import { shortenAddressSm } from "src/utils";
import {
	useAccountContext,
	useAssetContext,
	useConfigContext,
} from "src/contexts";
import { TotalBalanceValues } from "./Balances";
import numeral from "numeral";
import { useIsMobile } from "src/hooks/useIsMobile";

type Account = {
	name: string;
	address: string;
};

export function Account() {
	const { kernelAccount, accountExists, accountStorage, recoverSecretKey } =
		useAccountContext();
	const { assets, loadAssets, accountTokenService } = useAssetContext();

	const [totalBalanceValue, setTotalBalanceValue] =
		useState<TotalBalanceValues | null>(null);

	const { updateSelectedAction } = useConfigContext();

	const [account, setAccount] = useState<Account | null>(null);
	const [accountSwitchModalOpen, setAccountSwitchModalOpen] =
		useState<boolean>(false);
	const [accountCreateModalOpen, setAccountCreateModalOpen] =
		useState<boolean>(false);
	const { isMobile } = useIsMobile();

	useEffect(() => {
		console.log("accountExists in Account.tsx", accountExists);
		console.log("account in Account.tsx", account);
		if (accountStorage && !accountExists && !account) {
			// patch-work: wait a few seconds before opening the modal
			// to make sure accountStorage & accountExists is loaded
			setTimeout(() => {
				setAccountCreateModalOpen(true);
			}, 3000);
		} else {
			setAccountCreateModalOpen(false);
		}
	}, [accountStorage, accountExists, account]);

	useEffect(() => {
		console.log("accountStorage in Account.tsx", accountStorage);
		if (!accountStorage) return;

		const currentAccount = accountStorage.getCurrentAccount();
		console.log("currentAccount in Account.tsx", currentAccount);
		if (!currentAccount) return;

		const address = CompleteAddress.fromString(
			currentAccount.address
		).address.toString();

		console.log("address in Account.tsx", address);
		setAccount({
			name: currentAccount.name,
			address,
		});

		// kernelAccount just to reflect account changes
	}, [accountStorage, kernelAccount]);

	useEffect(() => {
		(async () => {
			await loadAssets();
		})();
	}, [accountTokenService]);

	useEffect(() => {
		if (!assets) return;
		const totalCryptoUSD = assets.reduce(
			(acc, asset) => acc + asset.balance * asset.price,
			0
		);
		const totalPublicUSD = assets.reduce(
			(acc, asset) => acc + asset.publicBalance * asset.price,
			0
		);
		const totalPrivateUSD = assets.reduce(
			(acc, asset) => acc + asset.privateBalance * asset.price,
			0
		);

		setTotalBalanceValue({ totalCryptoUSD, totalPublicUSD, totalPrivateUSD });
	}, [assets]);

	const getPrivateBalancePercentage = () => {
		if (!totalBalanceValue) return "50";
		return (
			((totalBalanceValue?.totalPrivateUSD || 0) /
				((totalBalanceValue?.totalPrivateUSD || 0) +
					(totalBalanceValue?.totalPublicUSD || 0))) *
			100
		).toFixed(2);
	};

	const getPublicBalancePercentage = () => {
		if (!totalBalanceValue) return "50";
		return (
			((totalBalanceValue?.totalPublicUSD || 0) /
				((totalBalanceValue?.totalPrivateUSD || 0) +
					(totalBalanceValue?.totalPublicUSD || 0))) *
			100
		).toFixed(2);
	};

	console.log("account in Account.tsx", account);

	return (
		<div className="bg-primary/80 shadow-md px-4 py-4 mb-6">
			<div className="flex flex-col sm:flex-row justify-between items-center">
				<div className="flex flex-col gap-2 w-full mx-4">
					<div className="flex flex-col w-full sm:w-auto">
						{account ? (
							<div className="flex flex-col sm:flex-row sm:gap-2 sm:justify-between">
								<div className="flex items-center gap-2">
									<h2 className="text-md font-semibold text-white/50 whitespace-nowrap">
										{account.name}
									</h2>
									<p className="text-xl font-semibold text-white">
										{numeral(totalBalanceValue?.totalCryptoUSD).format(
											"$0,0.00"
										)}
									</p>
								</div>
								<div className="flex flex-wrap sm:flex-nowrap items-center space-x-2 w-full sm:w-auto justify-start sm:justify-end">
									<div className="group relative mb-2 sm:mb-0">
										<button
											className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200"
											aria-label="Add Account"
											onClick={() => {
												updateSelectedAction("receive");
											}}
										>
											<ArrowDown className="w-5 h-5" />
										</button>
										<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
											Receive funds
										</span>
									</div>
									<div className="group relative mb-2 sm:mb-0">
										<button
											className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200"
											aria-label="Add Account"
											onClick={() => setAccountCreateModalOpen(true)}
										>
											<PlusCircle className="w-5 h-5" />
										</button>
										<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
											Add Account
										</span>
									</div>
									<div className="group relative mb-2 sm:mb-0">
										<button
											className="p-2 text-gray-200 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
											aria-label="Remove Account"
										>
											<Trash className="w-5 h-5" />
										</button>
										<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
											Remove Account
										</span>
									</div>
									<div className="group relative mb-2 sm:mb-0">
										<button
											className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200"
											aria-label="Switch Account"
											onClick={() => setAccountSwitchModalOpen(true)}
										>
											<ArrowUpDown className="w-5 h-5" />
										</button>
										<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
											Switch Account
										</span>
									</div>
									<div className="group relative mb-2 sm:mb-0">
										<button className="p-2 text-gray-200 hover:text-gray-700 rounded-lg hover:bg-gray-100 transition-colors duration-200">
											<RefreshCcw
												className="w-5 h-5"
												onClick={async () => await recoverSecretKey()}
											/>
										</button>
										<span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
											Refresh
										</span>
									</div>
								</div>
							</div>
						) : (
							<h2 className="mb-1 text-md font-medium text-gray-500 dark:text-gray-400">
								No Account Found
							</h2>
						)}
					</div>
					<div className="w-full rounded-lg flex flex-row gap-2">
						<div
							className="flex flex-col gap-2"
							style={{
								width: isMobile ? "auto" : `${getPrivateBalancePercentage()}%`,
							}}
						>
							<div className="bg-white hidden sm:block h-1 rounded-lg font-semibold" />
							<div className="flex items-center gap-1">
								<Shield className="w-4 h-4 text-white" />
								<p className="text-white font-semibold">
									{numeral(totalBalanceValue?.totalPrivateUSD || 0).format(
										"$0,0.00"
									)}
								</p>
								<p className="text-white/50 hidden sm:block text-sm">
									- Private Balance
								</p>
							</div>
						</div>
						<div
							className="flex flex-col gap-2"
							style={{
								width: isMobile ? "auto" : `${getPublicBalancePercentage()}%`,
							}}
						>
							<div className="bg-white/50 hidden sm:block h-1 rounded-lg font-semibold" />
							<div className="flex items-center gap-1">
								<GlobeIcon className="w-4 h-4 text-white/50" />
								<p className="text-white/50 font-semibold">
									{numeral(totalBalanceValue?.totalPublicUSD || 0).format(
										"$0,0.00"
									)}
								</p>
								<p className="text-white/50 hidden sm:block text-sm">
									- Public Balance
								</p>
							</div>
						</div>
					</div>
				</div>
			</div>
			<AccountSwitch
				opened={accountSwitchModalOpen}
				onClose={() => setAccountSwitchModalOpen(false)}
			/>
			<AccountCreate
				opened={accountCreateModalOpen}
				onClose={() => setAccountCreateModalOpen(false)}
			/>
		</div>
	);
}

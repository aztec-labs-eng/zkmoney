import { useEffect, useState } from "react";
import {
	AccountTokenService,
	ASSET_CONSTANTS,
	Token,
	TokenService,
} from "src/backend";
// TODO: remove and introduce pxe service.
import { useAccount } from "./useAccount";
import { useTokenAction } from "./useTokenAction";
import { Asset } from "src/utils/types";
import { usePXE } from "./usePXE";

export const useAsset = (
	accountHook: ReturnType<typeof useAccount> | undefined
) => {
	const kernelAccount = accountHook?.kernelAccount;
	const accountStorage = accountHook?.accountStorage;
	const transactionService = accountHook?.transactionService;

	const [tokenService, setTokenService] = useState<TokenService | null>(null);
	const [accountTokenService, setAccountTokenService] =
		useState<AccountTokenService | null>(null);

	const {
		sendTxHash,
		isLoading,
		error,
		setError,
		sendToken,
		shieldToken,
		unshieldToken,
	} = useTokenAction(tokenService!);

	const { pxe } = usePXE();

	const [assets, setAssets] = useState<Asset[] | null>(null);
	const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(
		undefined
	);
	const [tokens, setTokens] = useState<Token[]>([]);

	useEffect(() => {
		const initializeTokenService = () => {
			if (!pxe || !kernelAccount || !transactionService || tokenService) return;
			const _tokenService = new TokenService(
				pxe,
				kernelAccount,
				transactionService
			);
			setTokenService(_tokenService);
		};

		const initializeAccountTokenService = () => {
			if (!accountStorage || !tokenService || !pxe || accountTokenService)
				return;
			const _accountTokenService = new AccountTokenService(
				accountStorage,
				tokenService,
				pxe
			);
			setAccountTokenService(_accountTokenService);
		};

		initializeTokenService();
		initializeAccountTokenService();
	}, [
		pxe,
		accountStorage,
		kernelAccount,
		transactionService,
		tokenService,
		accountTokenService,
	]);

	const getAssets = async (tokens: Token[], isLocal: boolean = false) => {
		console.log("getAssets...");
		if (!accountTokenService) return;

		let balances: {
			[address: string]: { privateBalance: bigint; publicBalance: bigint };
		} = {};

		if (!isLocal) {
			balances = await accountTokenService.getAccountBalances();
			if (assets) {
				// if assets exist already, only replace balances
				const updatedAssets = assets.map((asset) => {
					const address = asset.address;
					const balanceInfo = balances[address];

					if (!balanceInfo) {
						// If no balance info is found, keep the existing asset unchanged
						return asset;
					}

					return {
						...asset,
						balance:
							Number(balanceInfo.privateBalance) +
							Number(balanceInfo.publicBalance),
						publicBalance: Number(balanceInfo.publicBalance),
						privateBalance: Number(balanceInfo.privateBalance),
					};
				});

				setAssets(updatedAssets);
				return;
			}
		} else {
			balances = await accountTokenService.getAccountBalancesFromLocalStorage();
			console.log("balances in getAssets (local): ", balances);
		}

		const _assets: Asset[] = tokens.map((token) => {
			const constAssetParams =
				ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS];

			return {
				...constAssetParams,

				address: token.address,
				symbol: token.symbol,
				name: token.name,
				decimals: token.decimals,

				balance:
					Number(balances[token.address].privateBalance) +
					Number(balances[token.address].publicBalance),
				publicBalance: Number(balances[token.address].publicBalance),
				privateBalance: Number(balances[token.address].privateBalance),
			};
		});

		setAssets(_assets);
	};

	const loadAssets = async (skipLocal: boolean = false) => {
		if (!accountTokenService) return;

		const currentTokens = accountTokenService.getCurrentAccountTokens();
		setTokens(currentTokens);

		if (currentTokens.length === 0) {
			console.log("No tokens found. len: ", currentTokens.length);
			setAssets([]);
			return;
		}

		if (!skipLocal) {
			await getAssets(currentTokens, true); // from local stroage
		}

		await getAssets(currentTokens); // from rollup
	};

	return {
		// services
		tokenService,
		accountTokenService,

		// assets
		assets,
		selectedAsset,
		setSelectedAsset,
		loadAssets,

		// from sendToken hook
		sendTxHash,
		isLoading,
		error,
		setError,
		sendToken,
		shieldToken,
		unshieldToken,
	};
};

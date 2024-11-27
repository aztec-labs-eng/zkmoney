import { useEffect, useState } from "react";
import {
  AccountTokenService,
  ASSET_CONSTANTS,
  Token,
  TokenService,
} from "src/backend";
import { useTokenAction } from "./useTokenAction";
import { Asset } from "src/utils/types";
import { useAccountContext, useConfigContext } from "src/contexts";

type Balances = {
  [address: string]: { privateBalance: bigint; publicBalance: bigint };
};

export const useAsset = () => {
  const { pxe } = useConfigContext();
  const { kernelAccount, accountStorage, transactionService } =
    useAccountContext();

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

  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<Asset | undefined>(
    undefined
  );

  const [assetsLoading, setAssetsLoading] = useState(false);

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
    console.log("getAssets assets: ", assets);
    if (!accountTokenService) return;

    let balances: Balances = {};

    if (isLocal) {
      console.log("getAssets (local)...");
      balances = await accountTokenService.getAccountBalancesFromLocalStorage();
      console.log("balances in getAssets (local): ", balances);
    } else {
      console.log("getAssets (rollup)...");
      balances = await accountTokenService.getAccountBalances();
      console.log("balances in getAssets (rollup): ", balances);
    }
    const updatedAssets = tokens.map((token) => {
      const constAssetParams =
        ASSET_CONSTANTS[token.symbol as keyof typeof ASSET_CONSTANTS];

      const tokenBalances = balances[token.address] ?? {
        privateBalance: 0n,
        publicBalance: 0n,
      };
      return {
        ...constAssetParams,
        ...token,

        balance:
          Number(tokenBalances.privateBalance) +
          Number(tokenBalances.publicBalance),
        publicBalance: Number(tokenBalances.publicBalance),
        privateBalance: Number(tokenBalances.privateBalance),
      };
    });

    setAssets(updatedAssets);
  };

  const loadAssets = async (skipLocal: boolean = false) => {
    console.log("loadAssets...");
    if (!accountTokenService) return;
    console.log("accountTokenService exists");
    setAssetsLoading(true);

    const currentTokens = accountTokenService.getCurrentAccountTokens();

    if (currentTokens.length === 0) {
      console.log("No tokens found. len: ", currentTokens.length);
      setAssets([]);
      setAssetsLoading(false);
      return;
    }

    if (skipLocal) {
      await getAssets(currentTokens); // from rollup
    } else {
      await getAssets(currentTokens, !skipLocal); // from local stroage
      await getAssets(currentTokens);
    }

    setAssetsLoading(false);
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
    assetsLoading,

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

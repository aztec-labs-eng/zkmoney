"use client";

import { useEffect, useState } from "react";
import {
  GlassWater,
  Loader2,
  PlusCircleIcon,
  RefreshCcw,
  ChevronLeft,
  ChevronRight,
  LockIcon,
  GlobeIcon,
  ShieldClose,
  Shield,
} from "lucide-react";
import { AddTokenModal } from "./modals/AddToken";
import { useAssetContext } from "src/contexts/useAssetContext";
import numeral from "numeral";

export type TotalBalanceValues = {
  totalCryptoUSD: number;
  totalPublicUSD: number;
  totalPrivateUSD: number;
};

const ITEMS_PER_PAGE = 10;

// create dummy assets
// const dummyAssets: Asset[] = Array.from({ length: 14 }, (_, index) => ({
// 	name: `Asset ${index}`,
// 	symbol: `ASSET${index}`,
// 	address: `0x${(Math.random() * 1e18).toString(16).padStart(40, "0")}`,
// 	decimals: 18,
// 	balance: 100,
// 	publicBalance: 100,
// 	privateBalance: 100,
// 	price: parseFloat((Math.random() * 100).toFixed(2)),
// 	change: parseFloat((Math.random() * 20 - 10).toFixed(2)),
// 	changeAmount: parseFloat((Math.random() * 20 - 10).toFixed(2)),
// 	logo: ``,
// }));

export function Balance() {
  const {
    assets,
    loadAssets,
    assetsLoading,
    setSelectedAsset,
    accountTokenService,
  } = useAssetContext();
  // const { loadAssets, setSelectedAsset, tokenService } = useAssetContext;
  // const assets = dummyAssets;

  const [totalBalanceValue, setTotalBalanceValue] =
    useState<TotalBalanceValues | null>(null);
  const [isFaucetLoading, setIsFaucetLoading] = useState(false);

  const [isAddTokenModalOpen, setIsAddTokenModalOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);

  const totalPages = Math.ceil((assets?.length || 0) / ITEMS_PER_PAGE);
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
  const endIndex = startIndex + ITEMS_PER_PAGE;
  const currentAssets = assets?.slice(startIndex, endIndex) || [];

  const openModal = () => setIsAddTokenModalOpen(true);
  const closeModal = () => setIsAddTokenModalOpen(false);

  const handleGetAssetSkipLocal = async () => {
    console.log("handleGetAssetSkipLocal...");
    await loadAssets(true);
  };

  useEffect(() => {
    const handleGetAssets = async () => {
      console.log("handleGetAssets...");
      await loadAssets();
    };

    handleGetAssets();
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

  const handleFaucet = async () => {
    if (!accountTokenService) return;
    setIsFaucetLoading(true);
    await accountTokenService.deployAndFaucet();
    setIsFaucetLoading(false);
    await handleGetAssetSkipLocal();
  };

  const handleAddToken = async (
    address: string,
    name: string,
    symbol: string,
    decimals: number
  ) => {
    if (!accountTokenService) return;
    await accountTokenService.addToken(address, name, symbol, decimals);
    closeModal();
  };

  const goToNextPage = () => {
    if (currentPage < totalPages) {
      setCurrentPage(currentPage + 1);
    }
  };

  const goToPrevPage = () => {
    if (currentPage > 1) {
      setCurrentPage(currentPage - 1);
    }
  };

  const getPrivateBalancePercentage = () => {
    return (
      ((totalBalanceValue?.totalPrivateUSD || 0) /
        ((totalBalanceValue?.totalPrivateUSD || 0) +
          (totalBalanceValue?.totalPublicUSD || 0))) *
      100
    ).toFixed(2);
  };

  return (
    <>
      <div>
        <div className="flex items-center gap-2 mb-2">
          <p className="text-sm font-semibold text-gray-600 dark:text-gray-400">
            Total
          </p>
          <p className="text-xl text-purple-600 font-semibold dark:text-gray-400">
            {numeral(totalBalanceValue?.totalCryptoUSD || 0).format("$0,0.00")}
          </p>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
          {/*<div>
            <h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
              Balance{" "}
              {totalBalanceValue
                ? `$${totalBalanceValue.totalCryptoUSD.toFixed(2)}`
                : ""}
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Public: $
              {totalBalanceValue
                ? totalBalanceValue.totalPublicUSD.toFixed(2)
                : "0"}{" "}
              | Private: $
              {totalBalanceValue
                ? totalBalanceValue.totalPrivateUSD.toFixed(2)
                : "0"}
            </p>
          </div>*/}
          <div className="bg-[#F9F5FD] w-full h-10 rounded-lg flex">
            <div
              style={{ width: `${getPrivateBalancePercentage()}%` }}
              className="bg-purple-600 h-full rounded-lg flex items-center justify-end px-4 py-4 gap-2 font-semibold"
            >
              <p className="text-white">
                {numeral(totalBalanceValue?.totalPrivateUSD || 0).format(
                  "$0,0.00"
                )}
              </p>
              <Shield className="w-4 h-4 text-white" />
            </div>
            <div className="h-full rounded-lg flex items-center justify-start px-3 py-4 gap-2 font-semibold">
              <GlobeIcon className="w-4 h-4 text-purple-600" />
              <p className="text-purple-600">
                {numeral(totalBalanceValue?.totalPublicUSD || 0).format(
                  "$0,0.00"
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center space-x-2 bg-gray-100 dark:bg-gray-800 rounded-md h-7">
              <button
                onClick={goToPrevPage}
                disabled={currentPage === 1}
                className="px-1.5 h-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <p className="text-xs text-gray-700 dark:text-gray-300 whitespace-nowrap">
                Page {currentPage} of {totalPages || 1}
              </p>
              <button
                onClick={goToNextPage}
                disabled={currentPage === totalPages || totalPages === 0}
                className="px-1.5 h-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <div className="group relative">
              <button
                onClick={handleGetAssetSkipLocal}
                className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap h-7"
              >
                {assetsLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCcw className="w-4 h-4" />
                )}
              </button>
              <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                {assetsLoading ? "Updating Balance" : "Refresh"}
              </span>
            </div>
            <div className="group relative">
              <button
                onClick={handleFaucet}
                className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap h-7"
              >
                {isFaucetLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <GlassWater className="w-4 h-4" />
                )}
              </button>
              <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                {isFaucetLoading
                  ? "Getting Faucet Tokens"
                  : "Claim Faucet Tokens"}
              </span>
            </div>
            <div className="group relative">
              <button
                onClick={openModal}
                className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap h-7"
              >
                <PlusCircleIcon className="w-4 h-4" />
              </button>
              <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                Add Token{" "}
              </span>
            </div>
          </div>
        </div>

        <table className="w-full">
          <thead>
            <tr className="border-b border-gray-200 dark:border-gray-700">
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
                Assets
              </th>
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
                Total Balance
              </th>
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 hidden sm:table-cell">
                Public Balance
              </th>
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 hidden sm:table-cell">
                Private Balance
              </th>
              <th className="text-left py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400 hidden sm:table-cell">
                Price
              </th>
              <th className="text-right py-3 px-4 text-sm font-medium text-gray-600 dark:text-gray-400">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {currentAssets.map((asset, index) => (
              <tr
                key={index}
                className="border-b border-gray-200 dark:border-gray-700 last:border-0"
              >
                <td className="py-3 px-4">
                  <div className="flex items-center gap-2">
                    {asset.logo !== "" && (
                      <img src={asset.logo} alt="logo" className="w-6 h-6" />
                    )}
                    <div className="font-medium text-gray-800 dark:text-gray-200">
                      {asset.name}
                    </div>
                  </div>
                </td>
                <td className="py-3 px-4">
                  <div className="text-gray-800 dark:text-gray-200">
                    ${(asset.balance * asset.price).toFixed(2)}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-200">
                    {asset.balance} {asset.symbol}
                  </div>
                </td>
                <td className="py-3 px-4 dark:text-gray-200 hidden sm:table-cell">
                  <div className="text-gray-800 dark:text-gray-200">
                    ${(asset.publicBalance * asset.price).toFixed(2)}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-200">
                    {asset.publicBalance} {asset.symbol}
                  </div>
                </td>
                <td className="py-3 px-4 dark:text-gray-200 hidden sm:table-cell">
                  <div className="text-gray-800 dark:text-gray-200">
                    ${(asset.privateBalance * asset.price).toFixed(2)}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-200">
                    {asset.privateBalance} {asset.symbol}
                  </div>
                </td>
                <td className="py-3 px-4 dark:text-gray-200 hidden sm:table-cell">
                  <div className="text-gray-800 dark:text-gray-200">
                    ${asset.price.toFixed(2)}
                  </div>
                  <div
                    className={`text-sm  ${
                      asset.change >= 0 ? "text-green-500" : "text-red-500"
                    }`}
                  >
                    {asset.change}%
                  </div>
                </td>
                <td className="py-3 px-4 text-right">
                  <button
                    onClick={() => setSelectedAsset(asset)}
                    className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
                  >
                    Manage
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!assets ||
          (assets.length === 0 && (
            <div className="py-5 mt-4 items-center text-center space-y-4">
              {assetsLoading ? (
                <>
                  <h2 className="text-gray-800 dark:text-gray-200">
                    Loading assets...
                  </h2>
                  <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
                </>
              ) : (
                <>
                  <h2 className="text-gray-800 dark:text-gray-200">
                    No assets found
                  </h2>
                </>
              )}
            </div>
          ))}
      </div>

      <AddTokenModal
        opened={isAddTokenModalOpen}
        onClose={closeModal}
        onSave={handleAddToken}
      />
    </>
  );
}

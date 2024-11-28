"use client";

import { useEffect, useState } from "react";
import {
  CopyCheckIcon,
  CopyIcon,
  RefreshCcw,
  Loader2,
  SquareArrowOutUpRight,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { EXPLORER_URL, shortenAddressSm, shortenTxHash } from "src/utils";
import { Transaction } from "src/backend/services";
import { useAccountContext } from "src/contexts";
import cn from "classnames";

const ITEMS_PER_PAGE = 10;

export function Transactions() {
  const { transactionService } = useAccountContext();
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [transactionsLoading, setTransactionsLoading] = useState(false);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [currentPage, setCurrentPage] = useState(1);

  const totalPages = Math.ceil(transactions.length / ITEMS_PER_PAGE);
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
  const endIndex = startIndex + ITEMS_PER_PAGE;
  const currentTransactions = [...transactions]
    .reverse()
    .slice(startIndex, endIndex);

  const loadTxs = async () => {
    setTransactionsLoading(true);
    if (!transactionService) return;
    const txs = await transactionService.getTransactions();
    setTransactions(txs);
    setTransactionsLoading(false);
  };

  useEffect(() => {
    loadTxs();
  }, [transactionService]);

  const copyTxHash = (txHash: string) => {
    navigator.clipboard.writeText(txHash).then(() => {
      setCopiedHash(txHash);
      setTimeout(() => setCopiedHash(null), 2000);
    });
  };

  const formatDate = (timestamp: number) => {
    const date = new Date(timestamp);
    return date.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "numeric",
      hour12: true,
    });
  };

  const actionAttribution = (action: string) => {
    const actions = {
      mint: "Minted",
      send: "Sent",
      shield: "Shielded",
      unshield: "Unshielded",
      redeem: "Redeemed",
    };
    return actions[action as keyof typeof actions] || "";
  };

  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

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

  return (
    <div className="w-full p-4">
      <div className="w-full bg-white dark:bg-gray-900 rounded-lg p-4">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
              Transactions
            </h2>
          </div>
          <div className="flex items-center space-x-2">
            <div className="flex items-center space-x-2 bg-gray-100 dark:bg-gray-800 rounded-md h-7">
              <button
                onClick={goToPrevPage}
                disabled={currentPage === 1}
                className="px-1.5 h-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs text-gray-700 dark:text-gray-300">
                Page {currentPage} of {totalPages || 1}
              </span>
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
                onClick={() => loadTxs()}
                className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap h-7"
              >
                {transactionsLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCcw className="w-4 h-4" />
                )}
              </button>
              <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                Refresh
              </span>
            </div>
          </div>
        </div>
        <div className="space-y-4 border-t border-gray-200 dark:border-gray-700 pt-3">
          {currentTransactions.map((tx, index) => (
            <div
              key={index}
              className="py-2 px-4 border-b border-gray-200 dark:border-gray-700 last:border-b-0"
            >
              <div className="flex justify-between items-center">
                <div className="flex flex-col justify-between h-full space-y-2">
                  <div className="flex items-center space-x-2">
                    <span className="font-semibold text-gray-800 dark:text-gray-200">
                      {tx.action
                        ? "Token " + capitalize(tx.action)
                        : "Contract Call"}
                    </span>
                  </div>
                  <div className="flex items-center space-x-2 text-sm text-gray-600 dark:text-gray-400">
                    <span>
                      Tx Hash: {tx.txHash && shortenTxHash(tx.txHash)}
                    </span>
                    <div className="relative">
                      <button
                        onClick={() => tx.txHash && copyTxHash(tx.txHash)}
                        className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
                        aria-label="Copy TxHash"
                      >
                        {copiedHash && copiedHash === tx.txHash ? (
                          <>
                            <span className="absolute -top-8 left-1/2 transform -translate-x-1/2 bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-800 text-xs py-1 px-2 rounded">
                              Copied!
                            </span>
                            <CopyCheckIcon className="w-4 h-4 mt-1 ml-1 text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300" />
                          </>
                        ) : (
                          <CopyIcon className="w-4 h-4 mt-1 ml-1" />
                        )}
                      </button>
                    </div>
                    <a
                      href={`${EXPLORER_URL}${tx.txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
                    >
                      <SquareArrowOutUpRight className="w-4 h-4" />
                    </a>
                  </div>
                </div>
                {tx.action && tx.token && (
                  <div className="flex hidden md:flex flex-col justify-between items-center h-full space-y-2">
                    <div className="flex items-center gap-2">
                      <img src={tx.token.logo} alt="logo" className="w-4 h-4" />
                      <div className="text-md font-medium text-center text-gray-800 dark:text-gray-200">
                        {tx.token.amount} {tx.token.symbol}
                        <br />
                      </div>
                    </div>
                    <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                      {tx.to &&
                        ` ${actionAttribution(tx.action)} to ${shortenAddressSm(
                          tx.to
                        )}`}
                    </div>
                  </div>
                )}
                <div className="flex flex-col justify-between items-end h-full space-y-2">
                  <div
                    className={cn(
                      "text-sm",
                      {
                        success: "text-green-600 dark:text-green-400",
                        failed: "text-red-600 dark:text-red-400",
                        pending: "text-yellow-600 dark:text-yellow-400",
                      }[tx.status] || "text-yellow-600 dark:text-yellow-400"
                    )}
                  >
                    {capitalize(tx.status)}
                  </div>
                  <div className="hidden sm:block text-sm text-gray-500 dark:text-gray-400">
                    {formatDate(tx.timestamp)}
                  </div>
                </div>
              </div>
            </div>
          ))}

          {transactions.length === 0 && (
            <div className="py-5 items-center text-center space-y-4">
              {transactionsLoading ? (
                <>
                  <h2 className="text-gray-800 dark:text-gray-200">
                    Loading transactions...
                  </h2>
                  <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
                </>
              ) : (
                <>
                  <h2 className="text-gray-800 dark:text-gray-200">
                    No transactions found
                  </h2>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

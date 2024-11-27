"use client";

import { useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  XIcon,
  CopyCheckIcon,
} from "lucide-react";
import { shortenAddress } from "src/utils";
import { TokenAction, TokenInTxService } from "src/backend";
import { FieldsOf, TxReceipt, TxStatus } from "@aztec/aztec.js";
import { tabsInAssetDetails as tabs } from "src/utils/constants";
import { useAccountContext } from "src/contexts/useAccountContext";
import { useAssetContext } from "src/contexts/useAssetContext";
import cn from "classnames";

export function AssetDetails({
  selectedMethod,
  setSelectedMethod,
  onClose,
}: {
  selectedMethod: string | undefined;
  setSelectedMethod: (method: string) => void;
  onClose: () => void;
}) {
  const { kernelAccount, transactionService } = useAccountContext();

  const {
    assets,
    selectedAsset,
    setSelectedAsset,

    // from sendTokenHook
    sendTxHash,
    isLoading,
    error,
    setError,
    sendToken,
    shieldToken,
    unshieldToken,
  } = useAssetContext();

  // const [selectedAsset, setSelectedAsset] = useState(initialAsset);
  const [sendType, setSendType] = useState<"public" | "private">("public");
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState<string>("");
  const [copied, setCopied] = useState(false);

  const copyAddress = () => {
    if (!kernelAccount) return;
    navigator.clipboard
      .writeText(kernelAccount.getAddress().toString())
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
  };

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (value === "" || /^\d*\.?\d*$/.test(value)) {
      setAmount(value);
    }
  };

  const handleMethodSelect = (method: string) => {
    setSelectedMethod(method === selectedMethod ? "" : method);
    setRecipient("");
    setAmount("");
  };

  const handleConfirm = async () => {
    // if (!kernelAccount) {
    // 	setError("kernelAccount is not connected");
    // 	return;
    // }

    if (!transactionService) {
      setError("Account transaction service not found");
      return;
    }

    if (!selectedAsset) {
      setError("No asset selected");
      return;
    }

    let result: FieldsOf<TxReceipt> | undefined;
    switch (selectedMethod) {
      case "send":
        result = await sendToken(
          selectedAsset.address,
          recipient,
          Number(amount),
          sendType === "public"
        );
        break;
      case "shield":
        setError("shield not supported due to bugs in redeem");
        return;

        // result = await shieldToken(
        // 	kernelAccount,
        // 	selectedAsset.address,
        // 	Number(amount)
        // );
        break;
      case "unshield":
        result = await unshieldToken(
          selectedAsset.address,
          recipient,
          Number(amount)
        );
        break;
    }

    if (!result) {
      setError("Something went wrong");
      return;
    }

    // add token transaction to account storage
    // TODO: this should be done in token service
    transactionService.addTokenTransaction(
      selectedMethod as TokenAction,
      {
        address: selectedAsset.address,
        name: selectedAsset.name,
        symbol: selectedAsset.symbol,
        decimals: selectedAsset.decimals,
        logo: selectedAsset.logo,
        amount: Number(amount),
        price: selectedAsset.price,
      } as TokenInTxService,
      result.status === TxStatus.SUCCESS ? "success" : "failed",
      result.txHash.toString(),
      recipient
    );

    // TODO:
    // if recipient is one of the accounts stored in local storage
    // should update thier "tokens" value...?
    // or better to create a event listener for incoming txs for each acc...?
    // or jsut brute-force actual balance for every load.
  };

  const isAssetDetailsMethod = (method: string): boolean => {
    return method === "send" || method === "shield" || method === "unshield";
  };

  const renderMethodContent = () => {
    switch (selectedMethod) {
      case "send":
        return (
          <div className="space-y-4">
            <div className="w-full max-w-md mx-auto">
              <div className="flex p-1 space-x-1 bg-gray-100 dark:bg-gray-700 rounded-lg">
                <button
                  onClick={() => setSendType("public")}
                  className={cn(
                    "flex-1 px-3 py-1 text-sm font-medium rounded-md transition-colors",
                    sendType === "public"
                      ? "bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow-sm"
                      : "text-gray-500 dark:text-gray-300 hover:text-gray-700 dark:hover:text-gray-100"
                  )}
                >
                  Public
                </button>
                <button
                  onClick={() => setSendType("private")}
                  className={`
            flex-1 px-3 py-1 text-sm font-medium rounded-md transition-colors
            ${
              sendType === "private"
                ? "bg-white dark:bg-gray-600 text-gray-900 dark:text-white shadow-sm"
                : "text-gray-500 dark:text-gray-300 hover:text-gray-700 dark:hover:text-gray-100"
            }
          `}
                >
                  Private
                </button>
              </div>
            </div>
            <input
              type="text"
              placeholder="Recipient Address"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
            />
            <input
              type="text"
              placeholder="Amount"
              value={amount}
              onChange={handleAmountChange}
              className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
            />
          </div>
        );
      case "shield":
      case "unshield":
        return (
          <div className="space-y-4">
            {selectedMethod === "unshield" && (
              <input
                type="text"
                placeholder="Address"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
              />
            )}
            <input
              type="text"
              inputMode="decimal"
              placeholder="Amount"
              value={amount}
              onChange={handleAmountChange}
              className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
            />
          </div>
        );
      default:
        return null;
    }
  };

  const receiveComponent = () => {
    return (
      <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
        <div className="h-full flex flex-col p-6">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
              Receive Asset
            </h2>

            <button
              onClick={onClose}
              className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
              aria-label="Close"
            >
              <XIcon className="w-6 h-6" />
            </button>
          </div>
          <p className="mt-2 mb-4 p-2 text-gray-500 dark:text-gray-400">
            This is the address of your Obsidion Account. Deposit funds by
            copying the address below.
          </p>
          <div className="space-y-6">
            <div className="flex items-center justify-between p-2 bg-gray-100 dark:bg-gray-700 rounded-md">
              <span className="text-sm text-gray-600 dark:text-gray-300">
                {kernelAccount &&
                  shortenAddress(kernelAccount.getAddress().toString())}
              </span>
              <button
                onClick={copyAddress}
                className="ml-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
              >
                {copied ? (
                  <CopyCheckIcon className="w-5 h-5 text-blue-500 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300" />
                ) : (
                  <CopyIcon className="w-5 h-5" />
                )}
              </button>
            </div>
            {/* <div className="flex justify-center">
							<img src={img} alt="QR Code" className="w-4/5" />
						</div> */}
          </div>
        </div>
      </div>
    );
  };

  if (
    assets &&
    assets.length === 0 &&
    isAssetDetailsMethod(selectedMethod ?? "")
  ) {
    return (
      <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
        <div className="h-full flex flex-col p-6">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
              Asset Details
            </h2>
            <button
              onClick={onClose}
              className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
              aria-label="Close"
            >
              <XIcon className="w-6 h-6" />
            </button>
          </div>
          <div className="flex-1 flex items-center justify-center">
            <p className="text-gray-500 dark:text-gray-400 text-lg">
              No Asset Found
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!selectedAsset) {
    if (isAssetDetailsMethod(selectedMethod ?? "")) {
      return (
        <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
          <div className="h-full flex flex-col p-6">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                Select an Asset
              </h2>
              <button
                onClick={onClose}
                className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
                aria-label="Close"
              >
                <XIcon className="w-6 h-6" />
              </button>
            </div>
            <div className="space-y-4">
              {assets &&
                assets.map((a) => (
                  <button
                    key={a.symbol}
                    onClick={() => setSelectedAsset(a)}
                    className="w-full p-4 bg-gray-100 dark:bg-gray-700 rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-lg font-medium text-gray-900 dark:text-gray-100">
                        {a.name}
                      </span>
                      <span className="text-gray-600 dark:text-gray-300">
                        {a.balance} {a.symbol}
                      </span>
                    </div>
                  </button>
                ))}
            </div>
          </div>
        </div>
      );
    } else if (selectedMethod === "receive") {
      return receiveComponent();
    } else {
      return null;
    }
  }

  return (
    <div className="fixed inset-y-0 right-0 w-full sm:w-[400px] bg-white dark:bg-gray-900 shadow-xl transform transition-transform duration-300 ease-in-out overflow-y-auto">
      <div className="h-full flex flex-col p-6">
        <div className="flex justify-between items-center mb-6">
          <div className="flex items-center gap-2">
            <span className="text-xl">
              <img src={selectedAsset.logo} alt="logo" className="w-6 h-6" />
            </span>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
              {selectedAsset.name}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
            aria-label="Close"
          >
            <XIcon className="w-6 h-6" />
          </button>
        </div>

        <div className="space-y-1 mb-6">
          <div className="text-3xl font-bold text-gray-900 dark:text-gray-100">
            ${selectedAsset.price.toFixed(2)}
          </div>
          <div
            className={cn(
              "text-md flex items-center",
              selectedAsset.change >= 0
                ? "text-green-500 dark:text-green-400"
                : "text-red-500 dark:text-red-400"
            )}
          >
            {selectedAsset.change >= 0 ? (
              <ArrowUpIcon className="w-4 h-4 mr-1" />
            ) : (
              <ArrowDownIcon className="w-4 h-4 mr-1" />
            )}
            ${selectedAsset.changeAmount.toFixed(2)} (
            {selectedAsset.change.toFixed(2)}%)
          </div>
        </div>
        <div className="flex justify-between w-full border-b border-gray-200">
          {tabs.map((tab) => {
            return (
              <button
                key={tab.id}
                onClick={() => setSelectedMethod(tab.id)}
                className={cn(
                  "flex items-center justify-center py-2 text-md font-medium transition-colors relative flex-1",
                  selectedMethod === tab.id
                    ? "text-purple-600 dark:text-blue-400"
                    : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50"
                )}
              >
                <tab.icon className="w-4 h-4 mr-2" />
                <span>{tab.label}</span>
                {selectedMethod === tab.id && (
                  <span className="absolute bottom-[-1px] bottom-0 left-0 right-0 w-full h-0.5 bg-purple-600 dark:bg-blue-600"></span>
                )}
              </button>
            );
          })}
        </div>

        <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
          {renderMethodContent()}
        </div>

        <div className="mt-auto">
          {selectedMethod && selectedMethod !== "receive" && (
            <>
              {error && (
                <div className="my-2 text-sm text-center text-red-500 dark:text-red-400">
                  {error}
                </div>
              )}
              <div className="flex justify-end gap-2 mb-4">
                <button
                  onClick={() => handleMethodSelect("")}
                  className={`
                    flex-1 py-2 px-4 rounded-xl font-medium transition-colors
                    ${
                      isLoading
                        ? "bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }
                  `}
                >
                  Back
                </button>
                <button
                  onClick={handleConfirm}
                  className={`
                    flex-1 py-2 px-4 rounded-xl font-medium text-white transition-colors
                    ${
                      isLoading
                        ? "bg-purple-300 dark:bg-blue-300 cursor-not-allowed"
                        : "bg-purple-500 hover:bg-purple-600 dark:bg-blue-500 dark:hover:bg-blue-600"
                    }
                  `}
                >
                  Confirm
                </button>
              </div>
              {sendTxHash && (
                <div className="my-2 text-sm text-center text-gray-500 dark:text-gray-400">
                  Tx Hash:{" "}
                  <span className="underline">
                    {shortenAddress("0x" + sendTxHash)}
                  </span>
                </div>
              )}
            </>
          )}
          <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
            <div className="flex justify-between items-center">
              <div className="text-sm text-gray-600 dark:text-gray-400">
                Balance
              </div>
              <div className="text-sm text-gray-900 dark:text-gray-100">
                ${(selectedAsset.balance * selectedAsset.price).toFixed(2)}
              </div>
            </div>
            <div className="flex justify-between items-center mt-1">
              <div className="text-xs text-gray-500 dark:text-gray-400">
                Public
              </div>
              <div className="text-xs text-gray-500 dark:text-gray-400">
                $
                {(selectedAsset.publicBalance * selectedAsset.price).toFixed(2)}
              </div>
            </div>
            <div className="flex justify-between items-center">
              <div className="text-xs text-gray-500 dark:text-gray-400">
                Private
              </div>
              <div className="text-xs text-gray-500 dark:text-gray-400">
                $
                {(selectedAsset.privateBalance * selectedAsset.price).toFixed(
                  2
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { CompleteAddress } from "@aztec/circuits.js";
import {
  RpcQueueRequest,
  AccountStorage,
  RequestAccountsParams,
} from "src/backend";
import { shortenAddress } from "src/utils";
import { obsidionLogoDark3 } from "src/assets";

type ConnectWalletProps = {
  isDarkTheme: boolean;
  currentRequest: RpcQueueRequest;
  accountStorage: AccountStorage;
  onConfirm: (extraParams: RequestAccountsParams) => void;
  onReject: () => void;
};

export function ConnectWallet(props: ConnectWalletProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [accounts, setAccounts] = useState<
    | {
        id: number;
        address: string;
      }[]
    | null
  >(null);

  useEffect(() => {
    const accountAddrs = props.accountStorage
      .getAccounts()
      .map((acc, index) => ({
        id: index,
        address: CompleteAddress.fromString(
          acc.address.toString()
        ).address.toString(),
      }));
    setAccounts(accountAddrs);
    const index = props.accountStorage.getCurrentIndex();
    setSelectedIndex(index ?? null);
  }, [props]);

  return (
    <div className="min-h-[540px] relative bg-gradient-to-b from-purple-100 to-purple-200 rounded-lg shadow-xl p-8">
      <div className="flex flex-col items-center space-y-6">
        <div className="flex items-center space-x-2">
          <img
            src={obsidionLogoDark3}
            alt="Obsidion Logo"
            className="md:hidden w-12 h-12"
          />
          <h1 className="text-4xl font-normal text-gray-800">
            Obsidion Wallet
          </h1>
        </div>
        <div className="flex flex-col items-center space-y-4">
          <h2 className="text-xl font-normal text-gray-700">
            {accounts && accounts.length > 0
              ? "Select account and confirm connection"
              : "Confirm connection"}
          </h2>

          {accounts && accounts.length > 0 && (
            <div className="w-full max-w-md space-y-3 mt-4">
              {accounts.map((account) => (
                <div
                  key={account.id}
                  className="flex items-center bg-white/50 backdrop-blur-sm rounded-lg p-4 transition-colors hover:bg-white/60"
                >
                  <input
                    type="checkbox"
                    id={`account-${account.id}`}
                    checked={account.id === selectedIndex}
                    onChange={() => setSelectedIndex(account.id)}
                    className="w-5 h-5 rounded border-gray-300 text-blue-500 focus:ring-blue-400"
                  />
                  <label
                    htmlFor={`account-${account.id}`}
                    className="ml-3 text-base font-medium text-gray-700"
                  >
                    {shortenAddress(account.address)}
                  </label>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="absolute bottom-8 left-8 right-8 flex justify-between">
        <button
          onClick={props.onReject}
          className="px-12 py-3 text-lg font-normal text-white bg-red-500 rounded-lg hover:bg-red-600 transition-colors duration-300 shadow-lg"
        >
          Reject
        </button>
        <button
          onClick={() => {
            props.accountStorage.setCurrentIndex(selectedIndex ?? undefined);
            props.onConfirm({ index: selectedIndex });
          }}
          className="px-12 py-3 text-lg font-normal text-white bg-blue-500 rounded-lg hover:bg-blue-600 transition-colors duration-300 shadow-lg"
        >
          Confirm
        </button>
      </div>
    </div>
  );
}

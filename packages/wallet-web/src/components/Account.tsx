import { useEffect, useState } from "react";
import {
  PlusCircle,
  Trash,
  ArrowUpDown,
  RefreshCcw,
  CopyIcon,
  CheckIcon,
} from "lucide-react";
import { AccountSwitch } from "./modals/AccountSwitch";
import { shortenAddressSm } from "src/utils/shortenAddr";
import { AccountCreate } from "./modals/AccountCreate";
import { ENC_KEY_TYPE, SIGN_KEY_TYPE } from "src/backend";
import { useAccountContext } from "src/contexts/useAccountContext";
import { Password } from "./modals/Password";
import { CompleteAddress } from "@aztec/aztec.js";

type Account = {
  name: string;
  address: string;
  signingType: string;
  secretKeyType: string;
};

export function Account() {
  const {
    kernelAccount,
    passwordReady,
    encKeyType,
    accountExists,
    accountStorage,
    recoverSecretKey,
  } = useAccountContext();

  const [account, setAccount] = useState<Account | null>(null);
  const [copySuccess, setCopySuccess] = useState(false);
  const [accountSwitchModalOpen, setAccountSwitchModalOpen] =
    useState<boolean>(false);
  const [accountCreateModalOpen, setAccountCreateModalOpen] =
    useState<boolean>(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState<boolean>(false);

  // this is ugly...
  useEffect(() => {
    if (
      accountExists &&
      encKeyType === ENC_KEY_TYPE.MANUAL &&
      !passwordReady &&
      !accountCreateModalOpen
    ) {
      setPasswordModalOpen(true);
    } else {
      setPasswordModalOpen(false);
    }
  }, [passwordReady, encKeyType, accountExists, accountCreateModalOpen]);

  useEffect(() => {
    if (accountStorage && !accountExists) {
      setAccountCreateModalOpen(true);
    }
  }, [accountStorage, accountExists]);

  useEffect(() => {
    if (accountStorage) {
      if (passwordModalOpen) {
        setAccount(null);
        return;
      }

      const currentAccount = accountStorage.getCurrentAccount();
      if (!currentAccount) return;
      const signingType =
        currentAccount.signKeyConfig.type == SIGN_KEY_TYPE.WEB_AUTHN
          ? "Touch ID"
          : "MultiSig";

      const secretKeyType =
        currentAccount.encKeyConfig.type == ENC_KEY_TYPE.MANUAL
          ? "Manual"
          : "Web3Auth";

      console.log("signingType: ", signingType);

      const address = CompleteAddress.fromString(
        currentAccount.address
      ).address.toString();

      setAccount({
        name: currentAccount.name,
        address,
        signingType,
        secretKeyType,
      });
    }
    // kernelAccount just to reflect account changes
  }, [accountStorage, kernelAccount, passwordModalOpen]);

  // Function to handle copying the address
  const copyAddress = () => {
    if (!account) return;
    navigator.clipboard.writeText(account.address).then(() => {
      setCopySuccess(true);
      setTimeout(() => setCopySuccess(false), 2000);
    });
  };

  const handleAddAccount = async () => {
    // recoverAccount / getAccount with provided secret key w/ webauthn recovery
  };

  const handleAccountRemove = async () => {
    // await removeAccount();
    // await loadAssets();
  };

  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg shadow-md px-6 py-4 mb-6">
      <div className="flex flex-col sm:flex-row justify-between items-start">
        <div className="flex flex-col w-full sm:w-auto mb-4 sm:mb-0">
          {account ? (
            <>
              <h2 className="mb-1 text-md font-medium text-gray-500 dark:text-gray-400">
                Current Account
              </h2>
              <div className="flex items-center space-x-2">
                <h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
                  {account.name}
                </h2>
                {/*<div className="flex items-center">
                  <h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
                    {shortenAddressSm(account.address)}
                  </h2>
                  <button
                    onClick={copyAddress}
                    className="ml-2 p-1 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                    aria-label="Copy Address"
                  >
                    {copySuccess ? (
                      <CheckIcon className="w-6 h-6 text-green-500" />
                    ) : (
                      <CopyIcon className="w-6 h-6 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200" />
                    )}
                  </button>
                </div>*/}
              </div>
              <div className="mt-3">
                <div className="flex items-start space-x-4">
                  <div className="space-y-1 items-start">
                    <h2 className="text-xs font-medium text-gray-500 dark:text-gray-400">
                      Account Type
                    </h2>
                    <p className="text-sm text-gray-900 dark:text-white mt-1 font-semibold">
                      {account.secretKeyType}
                    </p>
                  </div>
                  <div className="space-y-1 items-start">
                    <h2 className="text-xs font-medium text-gray-500 dark:text-gray-400">
                      Auth Type
                    </h2>
                    <p className="text-sm text-gray-900 dark:text-white mt-1 font-semibold">
                      {account.signingType}
                    </p>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <h2 className="mb-1 text-md font-medium text-gray-500 dark:text-gray-400">
              No Account Found
            </h2>
          )}
        </div>
        <div className="flex flex-wrap sm:flex-nowrap items-center space-x-2 w-full sm:w-auto justify-start sm:justify-end mt-4 sm:mt-0">
          <div className="group relative mb-2 sm:mb-0">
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
          <div className="group relative mb-2 sm:mb-0">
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
          <div className="group relative mb-2 sm:mb-0">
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
          <div className="group relative mb-2 sm:mb-0">
            <button className="p-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200">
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
      <AccountSwitch
        opened={accountSwitchModalOpen}
        onClose={() => setAccountSwitchModalOpen(false)}
      />
      <AccountCreate
        opened={accountCreateModalOpen}
        onClose={() => setAccountCreateModalOpen(false)}
      />
      <Password
        opened={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
      />
    </div>
  );
}

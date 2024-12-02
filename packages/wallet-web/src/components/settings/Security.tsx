"use client";

import { useEffect, useState } from "react";
import { Coins, Eye, Key, Shield, ShieldCheck } from "lucide-react";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";
import { useAccountContext } from "src/contexts";
import { RevealKey } from "../modals/RevealKey";

export function Security() {
  const { accountStorage } = useAccountContext();
  const { isMFAEnabled, enableMFA } = useWeb3Auth();

  const [encKeyType, setEncKeyType] = useState<string | null>(null);
  const [signKeyType, setSignKeyType] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  useEffect(() => {
    if (!accountStorage) return;

    try {
      const encKeyType = accountStorage.getEncKeyTypeForCurrentAccount();
      const signKeyType = accountStorage.getSignKeyTypeForCurrentAccount();

      setEncKeyType(encKeyType === 0 ? "Manual" : "Web3Auth");
      setSignKeyType(signKeyType === 0 ? "TouchID" : "Multisig");
    } catch (error) {
      console.error("Error fetching key types: ", error);
    }
  }, [accountStorage]);

  const handleRevealKey = () => {
    setIsModalOpen(true);
  };

  const handleRevealKeyModalClose = () => {
    setIsModalOpen(false);
  };

  const handleEnableMFA = async () => {
    if (isMFAEnabled) {
      setError("MFA is already enabled");
      setErrorId("enable-mfa");
    } else {
      console.log("enable MFA...");
      await enableMFA();
    }
  };

  const handleChangeKey = () => {
    console.log("change key");
    setError("Only TouchID is supported currently");
    setErrorId("change-key");
  };

  const handleEnableSpendLimit = () => {
    console.log("enable spend limit");
    setError("Not supported yet");
    setErrorId("enable-spend-limit");
  };

  const handleSetupRecovery = () => {
    console.log("setup recovery");
    setError("Not supported yet");
    setErrorId("setup-recovery");
  };

  return (
    <div className="space-y-8 max-w-full">
      {/* Secret Key Section */}
      <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
        <div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
          <div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
              Secret Key
            </h3>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Secret Key is a master key for deriving key pairs that back your
              account, such as nullifier key, incoming-viewing key,
              outgoing-viewing key, and note-tagging key.{" "}
              <a
                href="https://docs.aztec.network/aztec/concepts/accounts/keys"
                target="_blank"
                rel="noopener noreferrer"
                className="text-purple-600 hover:text-purple-700 dark:text-dark-link dark:hover:text-dark-link-hover transition-colors"
              >
                Learn more.
              </a>
            </p>
          </div>

          <div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
            <div className="flex flex-col items-start lg:items-end space-y-2">
              <span className="text-sm text-gray-500 dark:text-gray-400">
                Key Type: {encKeyType}
              </span>
              {encKeyType === "Web3Auth" && (
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  Web3Auth MFA: {isMFAEnabled ? "Enabled" : "Not Enabled"}
                </span>
              )}
            </div>
            <div className="flex gap-3 flex-nowrap">
              <button
                onClick={handleRevealKey}
                className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-dark-btn dark:hover:bg-dark-btn-hover rounded-md hover:bg-purple-100 transition-colors whitespace-nowrap inline-flex items-center"
              >
                <>
                  <Eye className="w-4 h-4 mr-2" />
                  Reveal Key
                </>
              </button>
              {encKeyType === "Web3Auth" && !isMFAEnabled && (
                <button
                  onClick={handleEnableMFA}
                  className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-dark-btn dark:hover:bg-dark-btn-hover rounded-md hover:bg-purple-100 transition-colors whitespace-nowrap inline-flex items-center"
                >
                  <Shield className="w-4 h-4 mr-2" />
                  Enable MFA
                </button>
              )}
            </div>
            {error && errorId === "enable-mfa" && (
              <p className="text-red-500">{error}</p>
            )}
          </div>
        </div>
      </div>

      {/* Modal */}
      {isModalOpen && (
        <RevealKey opened={isModalOpen} onClose={handleRevealKeyModalClose} />
      )}

      {/* Signing Key Section */}
      <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
        <div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
          <div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
              Signing Key
            </h3>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Signing Key is a key configured in account contract and used to
              sign messages and authorize transactions.{" "}
              <a
                href="https://docs.aztec.network/aztec/concepts/accounts/keys#signing-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="text-purple-600 hover:text-purple-700 dark:text-dark-link dark:hover:text-dark-link-hover transition-colors"
              >
                Learn more.
              </a>
            </p>
          </div>

          <div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
            <span className="text-sm text-gray-500 dark:text-gray-400">
              Key Type: {signKeyType}
            </span>
            <button
              onClick={handleChangeKey}
              className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-dark-btn dark:hover:bg-dark-btn-hover rounded-md hover:bg-purple-100 transition-colors whitespace-nowrap inline-flex items-center"
            >
              <Key className="w-4 h-4 mr-2" />
              Change Key
            </button>
            {error && errorId === "change-key" && (
              <p className="text-red-500">{error}</p>
            )}
          </div>
        </div>
      </div>

      {/* Recovery Section */}
      <div className="border-b border-gray-200 dark:border-gray-700 pb-6 mb-6">
        <div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
          <div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
              Recovery (Coming Soon)
            </h3>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Choose a trusted Recoverer to recover your Obsidion Account if you
              ever lose access. Enabling the Account recovery module will
              require a transaction.{" "}
              <a
                // href=""
                className="text-purple-600 hover:text-purple-700 dark:text-dark-link dark:hover:text-dark-link-hover transition-colors"
              >
                Learn more.
              </a>
            </p>
          </div>

          <div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
            <span className="text-sm text-gray-500 dark:text-gray-400">
              Status: Not Configured
            </span>
            <button
              onClick={handleSetupRecovery}
              className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-dark-btn dark:hover:bg-dark-btn-hover rounded-md hover:bg-purple-100 transition-colors whitespace-nowrap inline-flex items-center"
            >
              <ShieldCheck className="w-4 h-4 mr-2" />
              Setup Recovery
            </button>
            {error && errorId === "setup-recovery" && (
              <p className="text-red-500">{error}</p>
            )}
          </div>
        </div>
      </div>

      {/* Spending Limit Section */}
      <div className="px-4 flex flex-col lg:flex-row lg:justify-between lg:items-start gap-8">
        <div className="flex flex-col items-start space-y-8 w-full lg:max-w-[600px]">
          <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
            Spend Limit (Coming Soon)
          </h3>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Define a spend limit for assets held in your account.{" "}
            <a
              // href=""
              className="text-purple-600 hover:text-purple-700 dark:text-dark-link dark:hover:text-dark-link-hover transition-colors"
            >
              Learn more.
            </a>
          </p>
        </div>

        <div className="flex flex-col items-start lg:items-end space-y-8 w-full lg:w-auto">
          <span className="text-sm text-gray-500 dark:text-gray-400">
            Status: Not Configured
          </span>
          <button
            onClick={handleEnableSpendLimit}
            className="px-3 py-1 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-dark-btn dark:hover:bg-dark-btn-hover rounded-md hover:bg-purple-100 transition-colors whitespace-nowrap inline-flex items-center"
          >
            <Coins className="w-4 h-4 mr-2" />
            Enable Spend Limit
          </button>
          {error && errorId === "enable-spend-limit" && (
            <p className="text-red-500">{error}</p>
          )}
        </div>
      </div>
    </div>
  );
}

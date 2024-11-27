"use client";

import { useState } from "react";
import {
  SideMenuBar,
  Header,
  DappExplorer,
  AddressBook,
  Settings,
  AssetDetails,
  Home,
} from "src/components";
import { aztecLogoDark, aztecLogoLight } from "src/assets";
import { useThemeContext } from "src/contexts/Theme";
import { useAssetContext } from "src/contexts/useAssetContext";
import { Action, useConfigContext } from "src/contexts";
import cn from "classnames";

export function Main() {
  const { selectedAsset, setSelectedAsset } = useAssetContext();
  const { isDarkMode } = useThemeContext();
  const { selectedAction, selectedPage, updateSelectedAction, isAssetAction } =
    useConfigContext();

  console.log("selectedAction: ", selectedAction);
  console.log("selectedPage: ", selectedPage);

  const [isSidebarOpen, setIsSidebarOpen] = useState(true);

  return (
    <div className="flex min-h-screen bg-gray-50 dark:bg-gray-800">
      {/* Sidebar */}
      <SideMenuBar
        isSidebarOpen={isSidebarOpen}
        setIsSidebarOpen={setIsSidebarOpen}
        setSelectedAsset={setSelectedAsset}
      />
      {/* Main Content */}
      <div className="flex-1 flex flex-col">
        {/* Header */}
        <Header
          isSidebarOpen={isSidebarOpen}
          setIsSidebarOpen={setIsSidebarOpen}
        />
        <div
          className={cn(
            "flex-1 p-4",
            isDarkMode
              ? "bg-gradient-to-tr from-[#0c0c0c] to-[#191919]"
              : "bg-[#F9F5FD]"
          )}
        >
          <div className="flex flex-col h-full">
            {/* Content */}
            {selectedPage === "" ? (
              // <Home accountHook={accountHook} assetHook={assetHook} />
              <Home />
            ) : selectedPage === "apps" ? (
              <DappExplorer />
            ) : selectedPage === "addressbook" ? (
              <AddressBook />
            ) : selectedPage === "settings" ? (
              <Settings />
            ) : null}

            <div className="flex justify-center items-center mt-10 pb-10">
              <p
                className={cn(
                  "text-[16px] mr-[6px] opacity-50 cursor-pointer",
                  isDarkMode ? "text-white" : "text-black"
                )}
              >
                Powered by
              </p>
              <img
                src={isDarkMode ? aztecLogoLight : aztecLogoDark}
                alt="Aztec logo"
                width={80}
                height={80}
              />
            </div>
          </div>
        </div>{" "}
        <>
          {(selectedAsset || isAssetAction(selectedAction ?? "")) && (
            <>
              <div
                className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
                onClick={() => {
                  setSelectedAsset(undefined);
                  updateSelectedAction(undefined);
                }}
              />
              <AssetDetails
                selectedMethod={selectedAction ?? ""}
                setSelectedMethod={(method) =>
                  updateSelectedAction(method as Action)
                }
                onClose={() => {
                  setSelectedAsset(undefined);
                  updateSelectedAction(undefined);
                }}
              />
            </>
          )}
        </>
      </div>
    </div>
  );
}

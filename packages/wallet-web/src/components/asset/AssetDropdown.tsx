import { useState } from "react"
import { ChevronDown, GlassWater } from "lucide-react"
import cn from "classnames"
import { Asset } from "@obsidion/front-core"

interface AssetDropdownProps {
  selectedAsset: Asset | null
  assets: Asset[] | null
  onAssetSelect: (asset: Asset) => void
  onGetAssets?: () => void
  showPrivateBalanceOnly?: boolean
}

export function AssetDropdown({
  selectedAsset,
  assets,
  onAssetSelect,
  onGetAssets,
  showPrivateBalanceOnly = false,
}: AssetDropdownProps) {
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)

  const getDisplayBalance = (asset: Asset) => {
    return showPrivateBalanceOnly ? asset.privateBalance : asset.balance
  }

  const getDisplayValue = (asset: Asset) => {
    const balance = getDisplayBalance(asset)
    return (balance * asset.price).toFixed(2)
  }

  return (
    <div className="relative flex-1">
      <button
        onClick={() => setIsDropdownOpen(!isDropdownOpen)}
        className="w-full flex items-center gap-3 px-4 py-2 text-gray-900 bg-white border border-purple-500 dark:border-blue-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-800 dark:text-gray-200"
      >
        {selectedAsset ? (
          <>
            <img src={selectedAsset.logo} alt="logo" className="w-6 h-6" />
            <span className="flex-1 text-left">
              {selectedAsset.name === selectedAsset.symbol
                ? selectedAsset.name
                : selectedAsset.name + "(" + selectedAsset.symbol + ")"}
            </span>
          </>
        ) : (
          <span className="flex-1 text-left text-gray-500">Select an asset</span>
        )}
        <ChevronDown
          className={cn("h-4 w-4 transition-transform", isDropdownOpen ? "rotate-180" : "")}
        />
      </button>

      {isDropdownOpen && (
        <div className="absolute z-50 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-lg max-h-[300px] overflow-y-auto">
          {!assets || assets.length === 0 ? (
            <div className="p-4 text-center">
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">No assets available</p>
              {onGetAssets && (
                <button
                  onClick={() => {
                    onGetAssets()
                    setIsDropdownOpen(false)
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-purple-600 dark:text-blue-400 bg-purple-50 dark:bg-blue-900/30 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors"
                >
                  <GlassWater className="h-4 w-4" />
                  Get Assets
                </button>
              )}
            </div>
          ) : (
            <>
              {assets
                .filter((asset) => !showPrivateBalanceOnly || asset.privateBalance > 0)
                .map((asset) => (
                  <button
                    key={asset.address}
                    onClick={() => {
                      onAssetSelect(asset)
                      setIsDropdownOpen(false)
                    }}
                    className={cn(
                      "w-full flex items-center gap-3 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors",
                      selectedAsset?.address === asset.address ? "bg-gray-50 dark:bg-gray-700" : "",
                    )}
                  >
                    <img src={asset.logo} alt={asset.name} className="w-6 h-6" />
                    <div className="flex-1 text-left">
                      <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                        {asset.name} ({asset.symbol})
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                        ${getDisplayValue(asset)}
                      </div>
                      <div
                        className={cn(
                          "text-xs",
                          asset.change >= 0
                            ? "text-green-500 dark:text-green-400"
                            : "text-red-500 dark:text-red-400",
                        )}
                      >
                        {asset.change >= 0 ? "+" : ""}
                        {asset.change.toFixed(2)}%
                      </div>
                    </div>
                  </button>
                ))}
              {/* Add Get Assets button at the bottom of the list */}
              {onGetAssets && (
                <button
                  onClick={() => {
                    onGetAssets()
                    setIsDropdownOpen(false)
                  }}
                  className="w-full flex items-center gap-2 px-4 py-3 text-sm font-medium text-purple-600 dark:text-blue-400 hover:bg-purple-50 dark:hover:bg-blue-900/30 transition-colors border-t border-gray-200 dark:border-gray-700"
                >
                  <GlassWater className="h-4 w-4" />
                  Get More Assets
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

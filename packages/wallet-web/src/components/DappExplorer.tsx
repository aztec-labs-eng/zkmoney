import { ArrowLeft, Search } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import {
  nemiLogo,
  humanTechLogo,
  ravenHouseLogo,
  zkSnacksLogo,
  aztecscanLogo,
  somethingHappenedLogo,
  aztecRandomLogo,
} from "../assets"
import cn from "classnames"
import { useUIConfigContext } from "src/contexts"

const categories = ["All categories", "DeFi", "Bridge", "Gaming", "Infra", "NFT", "Social"]

const protocols = [
  {
    name: "Nemi",
    category: "DeFi",
    description: "Decentralized exchange that allows you to trade assets privately.",
    logo: nemiLogo,
    url: `https://app.nemi.fi?obsidion=${window.location.origin}`,
  },
  {
    name: "Human Tech",
    category: "Bridge",
    description: "Bridge between Aztec and Ethereum.",
    logo: humanTechLogo,
    url: "https://bridge.human.tech",
  },
  {
    name: "RavenHouse",
    category: "NFT",
    description: "Privacy-First NFT Platform on Aztec",
    logo: ravenHouseLogo,
    url: "https://app.ravenhouse.xyz",
  },
  {
    name: "zkSnacks",
    category: "NFT",
    description: "Mint your cryptographically delicious treats",
    logo: zkSnacksLogo,
    url: "https://zksnacks.nemi.fi/",
  },
  {
    name: "Aztecscan",
    category: "Infra",
    description: "Blockchain explorer for Aztec",
    logo: aztecscanLogo,
    url: "https://aztecscan.xyz",
  },
  {
    name: "Something Happened",
    category: "Infra",
    description: "Blockchain explorer for Aztec",
    logo: somethingHappenedLogo,
    url: "https://www.somethinghappened.wtf",
  },
  {
    name: "Aztec Explorer",
    category: "Infra",
    description: "Blockchain explorer for Aztec",
    logo: aztecRandomLogo,
    url: "https://www.aztecexplorer.xyz/",
  },
]

export function DappExplorer() {
  const { updateIsHeaderOpen } = useUIConfigContext()
  const [selectedCategory, setSelectedCategory] = useState("All categories")
  const [searchQuery, setSearchQuery] = useState("")
  const [embeddedUrl, setEmbeddedUrl] = useState<string | null>(() => {
    return localStorage.getItem("obsidion_dapp_url")
  })
  const [isLoading, setIsLoading] = useState(false)
  const [customUrlInput, setCustomUrlInput] = useState("")

  const filteredProtocols = protocols.filter((protocol) => {
    const matchesCategory =
      selectedCategory === "All categories" || protocol.category === selectedCategory
    const matchesSearch =
      protocol.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      protocol.description.toLowerCase().includes(searchQuery.toLowerCase())
    return matchesCategory && matchesSearch
  })

  useEffect(() => {
    // Get the previous route from sessionStorage
    const previousRoute = sessionStorage.getItem("previousRoute")
    const currentRoute = window.location.pathname

    // Store current route for next navigation
    sessionStorage.setItem("previousRoute", currentRoute)

    // Only reload if coming from a different route and not from a direct reload/visit to /apps
    if (previousRoute && previousRoute !== currentRoute && currentRoute.includes("/apps")) {
      window.location.reload()
    }
  }, [])

  useEffect(() => {
    if (embeddedUrl) {
      localStorage.setItem("obsidion_dapp_url", embeddedUrl)
      updateIsHeaderOpen(false)
    } else {
      localStorage.removeItem("obsidion_dapp_url")
      updateIsHeaderOpen(true)
    }
  }, [embeddedUrl])

  const handleCustomUrlEmbed = useCallback(() => {
    if (customUrlInput) {
      // Format URL if needed
      let formattedUrl = customUrlInput.trim()
      if (!formattedUrl.startsWith("http://") && !formattedUrl.startsWith("https://")) {
        formattedUrl = "https://" + formattedUrl
      }
      setIsLoading(true)
      setEmbeddedUrl(formattedUrl)
      setCustomUrlInput("")
    }
  }, [customUrlInput])

  const handleVisit = useCallback((url: string) => {
    setIsLoading(true)
    setEmbeddedUrl(url)
  }, [])

  const handleBack = useCallback(() => {
    setEmbeddedUrl(null)
    setIsLoading(false)
  }, [])

  const handleIframeLoad = useCallback((e: React.SyntheticEvent<HTMLIFrameElement, Event>) => {
    setIsLoading(false)
  }, [])

  useEffect(() => {
    if (embeddedUrl) {
      const timer = setTimeout(() => {
        if (isLoading) {
          setEmbeddedUrl(null)
          setIsLoading(false)
          alert("Failed to load the website within the expected time.")
        }
      }, 10000) // 10 seconds timeout

      return () => clearTimeout(timer)
    }
  }, [embeddedUrl, isLoading])

  return (
    <>
      {embeddedUrl ? (
        <div className="relative w-full px-4 pt-1 pb-3">
          <button
            onClick={handleBack}
            className="flex items-center gap-2 mb-2 px-2 py-1 bg-gray-100 rounded-lg bg-transparent hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
            aria-label="Back to explorer"
          >
            <ArrowLeft className="w-4 h-4 text-gray-600 dark:text-gray-400" />
            <span className="text-gray-700 dark:text-gray-300 text-xs font-medium">Back</span>
          </button>
          {isLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-gray-900 bg-opacity-50 z-50">
              <div className="animate-spin rounded-full h-32 w-32 border-t-2 border-b-2 border-purple-500"></div>
            </div>
          )}
          <iframe
            src={embeddedUrl}
            className="w-full h-[calc(130vh-200px)] border-0"
            title="Embedded DApp"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-storage-access-by-user-activation allow-popups-to-escape-sandbox"
            loading="lazy"
            onLoad={handleIframeLoad}
          />
        </div>
      ) : (
        <div
          className="px-6 pt-6 w-full flex flex-col"
          style={{ minHeight: "calc(100vh - 120px)" }}
        >
          <div className="w-full mb-6">
            <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-100 mb-6">
              Browse all protocols
            </h1>

            <div className="flex flex-col md:flex-row gap-8">
              {/* Categories Sidebar */}
              <div className="w-full md:w-64 space-y-2">
                {categories.map((category) => (
                  <button
                    key={category}
                    onClick={() => setSelectedCategory(category)}
                    className={cn(
                      "w-full text-left px-4 py-2 rounded-md transition-colors",
                      selectedCategory === category
                        ? "bg-primary/80 dark:bg-blue-900 text-white font-medium"
                        : "text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800",
                    )}
                  >
                    {category}
                  </button>
                ))}
              </div>

              {/* Main Content */}
              <div className="flex-1">
                {/* Search Bar */}
                <div className="relative mb-6">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 rounded-full border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500"
                  />
                </div>

                {/* Custom URL Embed Section */}
                <div className="mb-6 p-4 bg-white dark:bg-gray-800 rounded-lg shadow-sm">
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-3">
                    Embed Custom Website
                  </h3>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Enter website URL (e.g., example.com)"
                      value={customUrlInput}
                      onChange={(e) => setCustomUrlInput(e.target.value)}
                      className="flex-1 px-4 py-2 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCustomUrlEmbed()
                      }}
                    />
                    <button
                      onClick={handleCustomUrlEmbed}
                      disabled={!customUrlInput}
                      className={cn(
                        "px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap",
                        customUrlInput
                          ? "text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 hover:bg-purple-100 dark:hover:bg-blue-800"
                          : "text-gray-400 bg-gray-100 dark:bg-gray-700 cursor-not-allowed",
                      )}
                    >
                      Embed Website
                    </button>
                  </div>
                </div>

                {/* Protocol Cards - Scrollable Container with fixed height */}
                <div
                  className="overflow-y-auto pr-2"
                  style={{
                    maxHeight: "570px", // Fixed height for 5 cards approximately
                  }}
                >
                  <div className="space-y-4">
                    {filteredProtocols.map((protocol) => (
                      <div
                        key={protocol.name}
                        className="bg-white dark:bg-gray-800 rounded-lg p-6 shadow-sm hover:shadow-md transition-shadow"
                      >
                        <div className="flex items-start justify-between">
                          <div className="flex gap-4">
                            <img
                              src={protocol.logo}
                              alt={`${protocol.name} logo`}
                              className="w-12 h-12 rounded-lg object-cover flex-shrink-0 bg-white"
                            />
                            <div>
                              <div className="flex items-center gap-2 mb-1">
                                <h3 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                                  {protocol.name}
                                </h3>
                                <span className="px-2 py-1 text-sm rounded-md bg-purple-50 dark:bg-blue-900/50 text-purple-600 dark:text-blue-400">
                                  {protocol.category}
                                </span>
                              </div>
                              <p className="px-2 text-gray-600 dark:text-gray-400 text-sm">
                                {protocol.description}
                              </p>
                            </div>
                          </div>
                          <button
                            onClick={() => handleVisit(protocol.url)}
                            className="px-4 py-2 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap"
                          >
                            Open
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                {/* Footer - Smaller and more compact */}
                <div className="w-full mt-4 border-t border-gray-300 dark:border-gray-700">
                  <div className="py-3 mt-2 flex flex-col items-center justify-center">
                    <a
                      href="https://aztec.network/ecosystem"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-sm bg-purple-50 text-purple-600 dark:bg-blue-900/40 dark:text-blue-300 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800/60 transition-colors mb-2"
                    >
                      <span>Aztec's Official Ecosystem Page</span>
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                        <polyline points="15 3 21 3 21 9"></polyline>
                        <line x1="10" y1="14" x2="21" y2="3"></line>
                      </svg>
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

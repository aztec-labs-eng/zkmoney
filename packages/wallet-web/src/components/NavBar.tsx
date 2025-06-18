import { useEffect, useState } from "react"
import { Asset } from "src/types"
import {
  Settings,
  LayoutGrid,
  Book,
  Home,
  History,
  Info,
  NotebookPen,
  Mail,
  ExternalLink,
  IdCardIcon,
  FileText,
  KeyRound,
} from "lucide-react"
import { ArrowLeft } from "lucide-react"
import { obsidionLogoDark, obsidionLogoLight } from "src/assets"
import { useUIConfigContext } from "src/contexts"
import cn from "classnames"
import { useNavigate, useLocation, Link } from "react-router-dom"
import { IS_ANYTHING_IN_QUEUE_KEY } from "src/backend"

export function NavBar({
  isSidebarOpen,
  setIsSidebarOpen,
  saveSelectedAsset,
}: {
  isSidebarOpen: boolean
  setIsSidebarOpen: (isSidebarOpen: boolean) => void
  saveSelectedAsset: (asset: Asset | undefined) => void
}) {
  // const { hasActiveMonitors } = useServiceMonitoring()
  const { isMobile, isDarkMode, selectedPage, updateSelectedPage, showGetInfo, showNotes } =
    useUIConfigContext()
  const navigate = useNavigate()
  const location = useLocation()
  const [isDappOpen, setIsDappOpen] = useState(false)

  useEffect(() => {
    localStorage.setItem(IS_ANYTHING_IN_QUEUE_KEY, "false")
  }, [])

  // Set sidebar state based on mobile view
  useEffect(() => {
    setIsSidebarOpen(!isMobile)
  }, [isMobile, setIsSidebarOpen])

  // Sync selectedPage with URL when the component mounts or URL changes
  useEffect(() => {
    const path = location.pathname.substring(1)
    updateSelectedPage(path || "")
  }, [location.pathname, updateSelectedPage])

  useEffect(() => {
    const embeddedUrl = localStorage.getItem("obsidion_dapp_url")
    setIsDappOpen(!!embeddedUrl)

    // Set up a listener to check for changes to localStorage
    const handleStorageChange = () => {
      const currentEmbeddedUrl = localStorage.getItem("obsidion_dapp_url")
      setIsDappOpen(!!currentEmbeddedUrl)
    }

    window.addEventListener("storage", handleStorageChange)

    // Check periodically as well (for same-window changes)
    const interval = setInterval(handleStorageChange, 1000)

    return () => {
      window.removeEventListener("storage", handleStorageChange)
      clearInterval(interval)
    }
  }, [])

  const handleSidebarItemClick = (item: string) => {
    console.log("handleSidebarItemClick", "selectedPage", selectedPage, "item", item)
    if (selectedPage === item) {
      return
    }
    // If a DApp is open and trying to navigate away from apps page, show alert
    if (isDappOpen && selectedPage === "apps" && item !== "apps") {
      alert(
        `Please close the current embedded app by clicking "Back" in the top left corner before navigating away. Neverthless, don't close if you are in the middle of a transaction.`,
      )
      return
    }

    const isAnythingInQueue = localStorage.getItem(IS_ANYTHING_IN_QUEUE_KEY)
    if (selectedPage !== "apps" && item === "apps" && isAnythingInQueue === "true") {
      alert("Please wait for the current transaction to complete before visiting apps.")
      return
    }

    saveSelectedAsset(undefined)
    updateSelectedPage(item)

    // Navigate to the corresponding URL
    const previousRoute = sessionStorage.getItem("previousRoute")
    sessionStorage.setItem("previousRoute", item)
    if (item === "apps" || previousRoute === "apps") {
      window.location.href = item ? `/${item}` : "/"
    } else {
      navigate(item ? `/${item}` : "/")
    }

    if (isMobile) {
      setIsSidebarOpen(false)
    }
  }

  const getButtonClass = (item: string) =>
    `flex items-center w-full px-4 py-2 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 ${
      selectedPage === item ? "bg-gray-100 dark:bg-gray-800" : ""
    }`

  return (
    <>
      {isMobile && isSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/20 dark:bg-black/40 z-20"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}
      <aside
        className={cn(
          "fixed md:static inset-y-0 left-0 z-30 min-w-60 w-64 bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-700 transition-transform duration-300",
          isSidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex flex-col h-full relative">
          {/* Sidebar Header */}
          <div className="h-16 flex items-center px-4 border-b border-gray-200 dark:border-gray-700">
            <img
              src={isDarkMode ? obsidionLogoDark : obsidionLogoLight}
              alt="Obsidion Logo"
              className="w-45 h-8 ml-4"
            />
            <p className="text-xs text-gray-500 ml-2 pt-1.5">alpha</p>
            {isMobile && (
              <button
                onClick={() => setIsSidebarOpen(false)}
                className="ml-auto p-2 text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Scrollable area for navigation items - with bottom padding to prevent overlap with docs and legal links */}
          <nav className="flex-1 p-4 space-y-2 overflow-y-auto pb-32">
            <button
              onClick={() => handleSidebarItemClick("")}
              className={getButtonClass("")}
              data-nav-item="true"
            >
              <Home className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Home</span>
            </button>
            <button
              onClick={() => handleSidebarItemClick("transactions")}
              className={getButtonClass("transactions")}
              data-nav-item="true"
            >
              <History className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Transactions</span>
            </button>
            <button
              onClick={() => handleSidebarItemClick("apps")}
              className={getButtonClass("apps")}
              data-nav-item="true"
            >
              <LayoutGrid className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Apps</span>
            </button>
            <button
              onClick={() => handleSidebarItemClick("addressbook")}
              className={getButtonClass("addressbook")}
              data-nav-item="true"
            >
              <Book className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Contacts</span>
            </button>
            <button
              onClick={() => handleSidebarItemClick("email_payments")}
              className={getButtonClass("email_payments")}
              data-nav-item="true"
            >
              <Mail className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Pay To Email</span>
            </button>
            <button
              onClick={() => handleSidebarItemClick("identity")}
              className={getButtonClass("identity")}
            >
              <IdCardIcon className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Identity</span>
            </button>
            <button
              onClick={() => handleSidebarItemClick("recovery")}
              className={getButtonClass("recovery")}
            >
              <KeyRound className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Recovery</span>
            </button>
            {showNotes && (
              <button
                onClick={() => handleSidebarItemClick("note_discovery")}
                className={getButtonClass("note_discovery")}
                data-nav-item="true"
              >
                <NotebookPen className="w-5 h-5 mr-3 flex-shrink-0" />
                <span className="truncate">Note Discovery</span>
              </button>
            )}
            {showGetInfo && (
              <button
                onClick={() => handleSidebarItemClick("getinfo")}
                className={getButtonClass("getinfo")}
                data-nav-item="true"
              >
                <Info className="w-5 h-5 mr-3 flex-shrink-0" />
                <span className="truncate">PXE Info</span>
              </button>
            )}
            <button
              onClick={() => handleSidebarItemClick("settings")}
              className={getButtonClass("settings")}
            >
              <Settings className="w-5 h-5 mr-3 flex-shrink-0" />
              <span className="truncate">Settings</span>
            </button>
          </nav>

          {/* Legal and Docs section at bottom */}
          <div className="absolute bottom-0 left-0 right-0 bg-white dark:bg-gray-900 z-10">
            {/* Legal and Docs Links */}
            <div className="p-4 border-t border-gray-200 dark:border-gray-700 space-y-2">
              <Link
                to="https://docs.obsidion.xyz"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center w-full px-4 py-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300"
              >
                <ExternalLink className="w-5 h-5 mr-3 flex-shrink-0" />
                <span className="truncate">Docs</span>
              </Link>
              <Link
                to="/legal"
                className="flex items-center w-full px-4 py-2 rounded-lg hover:underline text-gray-700 dark:text-gray-300"
              >
                <FileText className="w-5 h-5 mr-3 flex-shrink-0" />
                <span className="truncate">Legal</span>
              </Link>
            </div>
          </div>
        </div>
      </aside>
    </>
  )
}

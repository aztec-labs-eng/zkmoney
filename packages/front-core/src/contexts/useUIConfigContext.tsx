import { createContext, useContext, ReactNode, useState, useEffect } from "react"
import { assert } from "ts-essentials"
import { UIConfigStorage, type UIConfig } from "src/backend/storages"
import { TokenAction } from "src/types"

export type Theme = "light" | "dark"

export type UseWindowDimensions = (params: {
  isMobile: boolean
  setIsMobile: (mobile: boolean) => void
}) => void

export type UseThemeSystem = (params: {
  isDarkMode: boolean
  setIsDarkMode: (dark: boolean) => void
}) => void

interface UIConfigContextProps {
  isMobile: boolean
  isDarkMode: boolean
  toggleTheme: () => void
  selectedAction: TokenAction | undefined
  updateSelectedAction: (action: TokenAction | undefined) => void
  selectedPage: string | undefined
  updateSelectedPage: (page: string | undefined) => void
  isHeaderOpen: boolean
  updateIsHeaderOpen: (isHeaderOpen: boolean) => void
  showNotes: boolean
  setShowNotes: (show: boolean) => void
  showGetInfo: boolean
  setShowGetInfo: (show: boolean) => void
  selectedSettingPage: string
  updateSelectedSettingPage: (page: string) => void
}

const UIConfigContext = createContext<UIConfigContextProps | undefined>(undefined)

export const UIConfigProvider = ({
  children,
  useWindowDimensions,
  useThemeSystem,
}: {
  children: ReactNode
  useWindowDimensions: UseWindowDimensions
  useThemeSystem: UseThemeSystem
}) => {
  const [isMobile, setIsMobile] = useState(true)
  const [isDarkMode, setIsDarkMode] = useState<boolean>(true)
  const [selectedPage, setSelectedPage] = useState<string | undefined>(undefined)
  const [selectedAction, setSelectedAction] = useState<TokenAction | undefined>(undefined)
  const [isHeaderOpen, setIsHeaderOpen] = useState<boolean>(true)
  const [showNotes, setShowNotes] = useState<boolean>(false)
  const [showGetInfo, setShowGetInfo] = useState<boolean>(false)
  const [selectedSettingPage, setSelectedSettingPage] = useState<string>("general")
  const [storageLoaded, setStorageLoaded] = useState<boolean>(false)

  // Use injected platform-specific hooks
  useWindowDimensions({ isMobile, setIsMobile })
  useThemeSystem({ isDarkMode, setIsDarkMode })

  useEffect(() => {
    const loadUIConfig = async () => {
      try {
        const storage = UIConfigStorage.get()
        const config = await storage.getUIConfig()
        setIsDarkMode(config.isDarkMode)
        setSelectedAction(config.selectedAction)
        setSelectedPage(config.selectedPage)
        setIsHeaderOpen(config.isHeaderOpen)
        setShowNotes(config.showNotes)
        setShowGetInfo(config.showGetInfo)
        setSelectedSettingPage(config.selectedSettingPage || "general")
        setStorageLoaded(true)
      } catch (error) {
        console.error("Failed to load UI config:", error)
        setStorageLoaded(true)
      }
    }

    loadUIConfig()
  }, [])

  useEffect(() => {
    if (storageLoaded) {
      saveUIConfig().catch(console.error)
    }
  }, [
    isDarkMode,
    selectedPage,
    selectedAction,
    isHeaderOpen,
    showNotes,
    showGetInfo,
    selectedSettingPage,
    storageLoaded,
  ])

  const toggleTheme = () => {
    setIsDarkMode((prevMode) => !prevMode)
  }

  const updateSelectedPage = (page: string | undefined) => {
    setSelectedPage(page)
    if (page !== "apps") {
      setIsHeaderOpen(true)
    }
  }

  const updateSelectedAction = (action: TokenAction | undefined) => {
    setSelectedAction(action)
  }

  const updateIsHeaderOpen = (isHeaderOpen: boolean) => {
    setIsHeaderOpen(isHeaderOpen)
  }

  const updateSelectedSettingPage = (page: string) => {
    setSelectedSettingPage(page)
  }

  const saveUIConfig = async () => {
    try {
      const storage = UIConfigStorage.get()
      const config: UIConfig = {
        isDarkMode,
        selectedAction,
        selectedPage,
        isHeaderOpen,
        showNotes,
        showGetInfo,
        selectedSettingPage,
      }
      await storage.setUIConfig(config)
    } catch (error) {
      console.error("Failed to save UI config:", error)
    }
  }

  return (
    <UIConfigContext.Provider
      value={{
        isMobile,
        selectedAction,
        updateSelectedAction,
        selectedPage,
        updateSelectedPage,
        isHeaderOpen,
        updateIsHeaderOpen,
        isDarkMode,
        toggleTheme,
        showNotes,
        setShowNotes,
        showGetInfo,
        setShowGetInfo,
        selectedSettingPage,
        updateSelectedSettingPage,
      }}
    >
      {children}
    </UIConfigContext.Provider>
  )
}

export const useUIConfigContext = () => {
  const context = useContext(UIConfigContext)
  assert(context, "useUIConfigContext must be used within a UIConfigProvider")
  return context
}

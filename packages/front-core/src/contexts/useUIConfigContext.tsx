import { createContext, useContext, ReactNode, useState, useEffect } from "react"
import { assert } from "ts-essentials"

type TokenAction = "send"

export type Theme = "light" | "dark"

interface UIConfig {
  selectedAction: TokenAction | undefined
  selectedPage: string | undefined
  isHeaderOpen: boolean
  isDarkMode: boolean
  showNotes: boolean
  showGetInfo: boolean
  selectedSettingPage: string | undefined
}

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

const key = "obsidion_ui_config"

export const UIConfigProvider = ({ children }: { children: ReactNode }) => {
  const [isMobile, setIsMobile] = useState(true)
  const [isDarkMode, setIsDarkMode] = useState<boolean>(true)
  const [selectedPage, setSelectedPage] = useState<string | undefined>(undefined)
  const [selectedAction, setSelectedAction] = useState<TokenAction | undefined>(undefined)
  const [isHeaderOpen, setIsHeaderOpen] = useState<boolean>(true)
  const [showNotes, setShowNotes] = useState<boolean>(false)
  const [showGetInfo, setShowGetInfo] = useState<boolean>(false)
  const [selectedSettingPage, setSelectedSettingPage] = useState<string>("general")

  useEffect(() => {
    const checkMobile = () => {
      const isMobileView = window.innerWidth < 768
      setIsMobile(isMobileView)
    }

    checkMobile()
    window.addEventListener("resize", checkMobile)
    return () => window.removeEventListener("resize", checkMobile)
  }, [])

  useEffect(() => {
    if (typeof window !== "undefined") {
      const storedConfig = localStorage.getItem(key)
      if (storedConfig) {
        const config: UIConfig = JSON.parse(storedConfig)
        setIsDarkMode(config.isDarkMode)
        setSelectedAction(config.selectedAction)
        setSelectedPage(config.selectedPage)
        setIsHeaderOpen(config.isHeaderOpen)
        setShowNotes(config.showNotes ?? false)
        setShowGetInfo(config.showGetInfo ?? false)
        setSelectedSettingPage(config.selectedSettingPage ?? "general")
      }
    }
  }, [])

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add("dark")
    } else {
      document.documentElement.classList.remove("dark")
    }

    if (
      selectedPage !== undefined ||
      selectedAction !== undefined ||
      isHeaderOpen !== undefined ||
      showNotes !== undefined ||
      showGetInfo !== undefined ||
      selectedSettingPage !== undefined
    ) {
      saveUIConfig()
    }
  }, [
    isDarkMode,
    selectedPage,
    selectedAction,
    isHeaderOpen,
    showNotes,
    showGetInfo,
    selectedSettingPage,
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

  const saveUIConfig = () => {
    const config: UIConfig = {
      isDarkMode,
      selectedAction,
      selectedPage,
      isHeaderOpen,
      showNotes,
      showGetInfo,
      selectedSettingPage,
    }
    localStorage.setItem(key, JSON.stringify(config))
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

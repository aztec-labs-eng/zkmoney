import { createContext, useContext, ReactNode, useState, useEffect } from "react"
import { assert } from "ts-essentials"

export type Action = "send" | "receive"
export type Theme = "light" | "dark"

interface UIConfig {
  selectedAction: Action | undefined
  selectedPage: string | undefined
  isHeaderOpen: boolean
  isDarkMode: boolean
}

interface UIConfigContextProps {
  isMobile: boolean
  isDarkMode: boolean
  toggleTheme: () => void
  selectedAction: Action | undefined
  updateSelectedAction: (action: Action | undefined) => void
  selectedPage: string | undefined
  updateSelectedPage: (page: string | undefined) => void
  isHeaderOpen: boolean
  updateIsHeaderOpen: (isHeaderOpen: boolean) => void
}

const UIConfigContext = createContext<UIConfigContextProps | undefined>(undefined)

const key = "obsidion_ui_config"

export const UIConfigProvider = ({ children }: { children: ReactNode }) => {
  const [isMobile, setIsMobile] = useState(true)
  const [isDarkMode, setIsDarkMode] = useState<boolean>(true)
  const [selectedPage, setSelectedPage] = useState<string | undefined>(undefined)
  const [selectedAction, setSelectedAction] = useState<Action | undefined>(undefined)
  const [isHeaderOpen, setIsHeaderOpen] = useState<boolean>(true)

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
      }
    }
  }, [])

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add("dark")
    } else {
      document.documentElement.classList.remove("dark")
    }

    if (selectedPage !== undefined || selectedAction !== undefined || isHeaderOpen !== undefined) {
      saveUIConfig()
    }
  }, [isDarkMode, selectedPage, selectedAction, isHeaderOpen])

  const toggleTheme = () => {
    setIsDarkMode((prevMode) => !prevMode)
  }

  const updateSelectedPage = (page: string | undefined) => {
    setSelectedPage(page)
    if (page !== "apps") {
      setIsHeaderOpen(true)
    }
  }

  const updateSelectedAction = (action: Action | undefined) => {
    setSelectedAction(action)
  }

  const updateIsHeaderOpen = (isHeaderOpen: boolean) => {
    setIsHeaderOpen(isHeaderOpen)
  }

  const saveUIConfig = () => {
    // update local storage for ui config
    const config: UIConfig = {
      isDarkMode: isDarkMode,
      selectedAction: selectedAction,
      selectedPage: selectedPage,
      isHeaderOpen: isHeaderOpen,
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

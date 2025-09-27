import { useEffect } from "react"

export const useWindowDimensions = (params: {
  isMobile: boolean
  setIsMobile: (mobile: boolean) => void
}) => {
  const { setIsMobile } = params

  useEffect(() => {
    const checkMobile = () => {
      const isMobileView = window.innerWidth < 768
      setIsMobile(isMobileView)
    }

    checkMobile()
    window.addEventListener("resize", checkMobile)
    return () => window.removeEventListener("resize", checkMobile)
  }, [setIsMobile])
}

export const useThemeSystem = (params: {
  isDarkMode: boolean
  setIsDarkMode: (dark: boolean) => void
}) => {
  const { isDarkMode } = params

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add("dark")
    } else {
      document.documentElement.classList.remove("dark")
    }
  }, [isDarkMode])
}

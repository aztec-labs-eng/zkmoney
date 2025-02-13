import Lottie from "lottie-react"
import loaderDark from "src/assets/animations/loader-dark.json"
import loaderLight from "src/assets/animations/loader-light.json"
import { useUIConfigContext } from "src/contexts"

export default function Loader({ className }: { className?: string }) {
  const { isDarkMode } = useUIConfigContext()

  return (
    <Lottie
      className={className}
      animationData={isDarkMode ? loaderDark : loaderLight}
      loop={true}
    />
  )
}

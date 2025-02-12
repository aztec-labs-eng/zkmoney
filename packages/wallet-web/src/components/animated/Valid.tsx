import Lottie from "lottie-react"
import valid from "src/assets/animations/valid.json"

export default function Valid({ className }: { className?: string }) {
  return <Lottie className={className} animationData={valid} loop={false} />
}

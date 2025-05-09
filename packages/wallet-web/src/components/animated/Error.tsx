import Lottie from "lottie-react"
import error from "src/assets/animations/error.json"

//test
export default function Error({ className }: { className?: string }) {
  return <Lottie className={className} animationData={error} loop={false} />
}

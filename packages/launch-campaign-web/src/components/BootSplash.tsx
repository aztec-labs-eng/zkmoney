import { Backdrop } from "./Chrome"
import { Spinner } from "./Modal"

/** The wait before any screen exists: nothing on it belongs to a user. */
export function BootSplash() {
  return (
    <div className="lcw-screen">
      <Backdrop dim />
      <div className="lcw-signing-in">
        <Spinner size={40} />
      </div>
    </div>
  )
}

import type { Store } from "@obsidion/front-core"
import type { ScreenFlow } from "../../parts/useScreenFlow"

/**
 * The deposit sheet Home asks for goes with Home's route: leaving it drops the request, so the
 * page's loader never waits over another page. Home mounting keeps a request the signup made
 * before it, and a restart on the same route, such as a StrictMode replay, keeps it too.
 */
export function depositSheetFlow(
  asked: Pick<Store<boolean>, "set">,
  path: () => string,
): ScreenFlow {
  return {
    start(signal) {
      const at = path()
      signal.addEventListener("abort", () => {
        if (path() !== at) asked.set(false)
      })
    },
  }
}

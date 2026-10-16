import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/sdk"
import { GOOGLE_CALLBACK_PATH } from "./features/paylink/googleAuth"
import { warmBarretenberg } from "./platform/bbWasm"
import { originWasFresh } from "./platform/storage/freshOrigin"
import { isPayPath } from "./ui/PxeBoot"

/** Starts what the boot waits on, as soon as the wallet chunk runs. */
export function warmBoot(pathname: string): void {
  // Before this page creates a wallet database of its own.
  void originWasFresh()
  // A pay page's PXE waits for a screen to need it, and the sign-in popup boots none.
  if (isPayPath(pathname) || pathname === GOOGLE_CALLBACK_PATH) return
  // The PXE's largest download.
  const barretenberg = warmBarretenberg()
  // A payment link's first read loads its escrow's artifact: fetched once that download is in.
  if (pathname === "/link") {
    void barretenberg
      .then(() => getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect))
      .catch(() => {})
  }
}

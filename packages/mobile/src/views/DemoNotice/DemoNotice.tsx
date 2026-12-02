import { Notice } from "@obsidion/mobile-ds"
import { copy } from "./DemoNotice.copy"

/** Wallet's notice while the demo runs: the balance and activity are samples. */
export function DemoNotice() {
  return <Notice icon="info" title={copy.title} body={copy.body} />
}

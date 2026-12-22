import type { SipaOrigin } from "@obsidion/front-core"
import type { SipaPortalTerms } from "@obsidion/sdk"
import type { Address } from "viem"
import { DEMO_L1_TOKEN, DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { DEMO_DEPOSIT_FEE, DEMO_TX_AMOUNT_CAP } from "../../../src/dev/fakeL1Rpc"

export const DEMO_ORIGIN: SipaOrigin = {
  sipaFactory: "0xfac7fac7fac7fac7fac7fac7fac7fac7fac7fac7",
  implementation: "0x1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e",
  intentHash: "0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
  rollupVersion: "1821665230",
  resweepable: false,
  protocol: "account",
  recoveryAccount: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
  recoveryCommitment: "0x00c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0",
  accountFactory: "0xacc0acc0acc0acc0acc0acc0acc0acc0acc0acc0",
  get forwardingTable() {
    return DEMO_OXIDE_TUPLE.forwardingTable as Address
  },
}

export const ORIGIN_PORTAL = "0x0707070707070707070707070707070707070707"

export function originFixture(): "other" | "failing" | null {
  const value = new URLSearchParams(location.search).get("originFixture")
  if (value === null) return null
  if (value !== "other" && value !== "failing") throw new Error(`Unknown origin fixture: ${value}`)
  return value
}

const RETRY_CONTROLS = [
  '[data-testid="about-limits-capacity-retry"]',
  '[data-testid="deposit-pending-reason"] button',
  '[data-testid="funding-capacity-retry"]',
].join(", ")
let retried = false
document.addEventListener(
  "click",
  (event) => {
    if ((event.target as Element | null)?.closest?.(RETRY_CONTROLS)) retried = true
  },
  true,
)

export async function captureSipaPortalTerms(): Promise<SipaPortalTerms> {
  const origin = originFixture()
  if (origin === "failing" && !retried) throw new Error("capture: portal lookup failed")
  return {
    portal: (origin ? ORIGIN_PORTAL : DEMO_OXIDE_TUPLE.portal) as Address,
    token: DEMO_L1_TOKEN,
    depositFee: DEMO_DEPOSIT_FEE,
    txAmountCap: DEMO_TX_AMOUNT_CAP,
  }
}

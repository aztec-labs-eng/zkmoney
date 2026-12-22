import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { SipaDeposit, Session } from "@obsidion/front-core"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveRecoveryAddress } from "@obsidion/sdk"
import type { Address } from "viem"
import {
  DEMO_L1_FUNDER,
  DEMO_L1_TOKEN,
  DEMO_L2_ADDRESS,
  demoStealthKey,
} from "../../../src/dev/demoFixtures"
import { captureDemo, captureSession } from "./control"
import { ROLLUP, SIPA, SIPA_NEXT } from "./data"

const STATES = ["unresolved", "unresolved-funded"] as const
type DesktopState = (typeof STATES)[number]
const KEY = "ui-capture.desktop-state"
const LATE_TRANSFER_MS = 5000

export function desktopState(): DesktopState | null {
  if (!captureDemo.active()) return null
  const requested = new URLSearchParams(location.search).get("desktopFixture")
  if (requested === "off") {
    sessionStorage.removeItem(KEY)
    return null
  }
  const value = requested ?? sessionStorage.getItem(KEY)
  if (value === null) return null
  if (!STATES.includes(value as DesktopState)) throw new Error(`Unknown desktop fixture: ${value}`)
  sessionStorage.setItem(KEY, value)
  return value as DesktopState
}

export function installDesktopBridge(): void {
  ;(globalThis as { __ZKMONEY_DESKTOP_BRIDGE__?: unknown }).__ZKMONEY_DESKTOP_BRIDGE__ = {
    l1SubmitPath: "/__capture/l1-submit",
    capabilities: ["recheck"],
  }
  delete (window as { ethereum?: unknown }).ethereum
}

export async function seedPublishedAddress(session: Session, sipaAddress: Address): Promise<void> {
  const messageSecret = Fr.random()
  const record: SipaDeposit = {
    sipaAddress,
    recipientL2Address: DEMO_L2_ADDRESS,
    messageSecret: messageSecret.toString(),
    recipientHash: Fr.random().toString(),
    recoveryAddress: deriveRecoveryAddress(demoStealthKey().publicKey, messageSecret).toString(),
    l1ChainId: 11155111,
    amountAtomic: "0",
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    tokenAddress: DEMO_L1_TOKEN,
    phase: "broadcast",
    startTime: Date.now(),
  }
  await session.sipaDeposits.adopt({ ...record, networkId: ROLLUP })
}

const unresolved = new Set<string>()

export function nextPooledAddress(): Address {
  return unresolved.has(SIPA.toLowerCase()) ? SIPA_NEXT : SIPA
}

export function sendUnresolved(target: Address): void {
  unresolved.add(target.toLowerCase())
  if (desktopState() !== "unresolved-funded") return
  setTimeout(() => {
    void captureSession().sipaDeposits.apply(target, {
      type: "observed",
      fields: {
        phase: "funded",
        amountAtomic: (24n * 10n ** 18n).toString(),
        fundingTxHash: `0x${"0d".repeat(32)}`,
        fundingFromAddress: DEMO_L1_FUNDER,
      },
    })
  }, LATE_TRANSFER_MS)
}

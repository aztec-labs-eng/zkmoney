import {
  selectVerifiedRoutes,
  verifiedSipaSet,
  WalletError,
  type Session,
  type SipaDepositFields,
} from "@obsidion/front-core"
import { sipaPoolDeployment } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { ACCOUNT, SIPA } from "../../../src/dev/mockDeposit"
import { DEMO_NETWORK_ID } from "../../../src/dev/demoFixtures"
import { DEMO_DEPOSIT_FEE, DEMO_L1_TOKEN } from "../../../src/dev/fakeL1Rpc"
import { credentialFixture } from "./credential-read"
import { TX_HASH } from "./data"
import { VERIFIED_PROFILE } from "./verified-route"

const DAY = 86_400
const STEPS = ["authorizing", "publishing", "ready", "lapsed", "recoverable"] as const
type VerifiedStep = (typeof STEPS)[number]

/** A pooled verified address, for a screen open on a coin the verified route does not take. */
const POOLED = `0x${"e1".repeat(20)}`

/**
 * `?verifiedFixture=<step>`, with a credential fixture: the account's verified address, the demo's
 * deposit address, its authorization at that step. A `lapsed` one is past its deadline, and a
 * `recoverable` one was sent 60,000 DAI, over its ceiling. With `?coin=` naming a coin other than
 * the route's DAI, the demo's address is a plain one, and the verified address waits in the pool.
 */
export function verifiedFixture(): VerifiedStep | null {
  const name = new URLSearchParams(location.search).get("verifiedFixture")
  if (name === null || !credentialFixture()) return null
  if (!STEPS.includes(name as VerifiedStep))
    throw new WalletError("invariant", `unknown verified fixture ${name}`)
  return name as VerifiedStep
}

/** Adopts the account's verified address at `step`, in the verified pool of today. */
export async function seedVerifiedAddress(session: Session, step: VerifiedStep): Promise<void> {
  const { deployment } = await session.page.chain.oxideDeployment.read()
  const routes = selectVerifiedRoutes(deployment, VERIFIED_PROFILE)
  const account = session.identity.get().value?.address
  if (!routes || !account)
    throw new WalletError("invariant", "the verified fixture needs the route and an account")
  const now = Date.now()
  const coin = new URLSearchParams(location.search).get("coin")
  const onRoute = !coin || coin.toUpperCase() === "DAI"
  const deadline = Math.floor(now / 1000) + (step === "lapsed" ? -DAY : 5 * DAY)
  const landed = step === "ready" || step === "lapsed" || step === "recoverable"
  const sent = step === "recoverable" && {
    amount: "60000",
    fee: DEMO_DEPOSIT_FEE.toString(),
    tokenAddress: DEMO_L1_TOKEN,
    tokenDecimals: 18,
    fundingTokenSymbol: "DAI",
    fundingTxHash: TX_HASH,
    fundingFromAddress: ACCOUNT,
    walletName: "MetaMask",
    walletAddress: ACCOUNT,
  }
  const record = {
    networkId: DEMO_NETWORK_ID,
    l1ChainId: session.page.config.l1ChainId,
    sipaAddress: onRoute ? SIPA : POOLED,
    recipientL2Address: account,
    messageSecret: `0x${"0b".repeat(32)}`,
    recipientHash: `0x${"0c".repeat(32)}`,
    recoveryAddress: account,
    amount: "0",
    tokenSymbol: "DAI",
    phase: sent ? "recoverable" : "resolved",
    startTime: sent ? now - 4 * 60_000 : now,
    ...sent,
    slot: {
      day: Math.floor(now / (DAY * 1000)),
      nonce: 1,
      deployment: sipaPoolDeployment(verifiedSipaSet(routes.bridge.tuple, routes)),
    },
    verified: {
      authorizations: [
        {
          operationId: "capture-authorize",
          deadline,
          maxAmount: routes.bridge.verification.depositLimit,
          ...(step !== "authorizing" && { authorized: true }),
          ...(landed && { log: { operationId: "capture-log", landed: true } }),
        },
      ],
      // The sheet showed it once it took deposits.
      ...(landed && onRoute && { shownAt: now }),
    },
  } as unknown as SipaDepositFields
  await session.sipaDeposits.adopt(record)
}

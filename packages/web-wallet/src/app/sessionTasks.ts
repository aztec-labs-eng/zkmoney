import type { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { MessagingPort } from "@obsidion/wallet-features/flows/contacts/inbox"
import { sessionFront, type FrontPorts } from "@obsidion/wallet-features/flows/sessionFront"
import type { SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import type { DemoMode } from "../dev/demoFlag"
import { fixedBugReports } from "../lib/feedback"
import { contractAddresses } from "../session/contractAddresses"
import { signedInAccount } from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { markWalletOpened } from "../platform/storage/deviceKeys"
import { messagingCapability } from "../platform/xmtp/messagingCapability"
import { WebXmtpClient } from "../platform/xmtp/WebXmtpClient"
import { buildBackupAddDeps, buildBackupFlowDeps } from "./backupPasskeyRuntime"
import type { Page } from "./sessionDeps"
import { signInDeps } from "./signInDeps"

export const webPorts = (demo: Pick<DemoMode, "active">, network: Network): FrontPorts => ({
  catchUp: {
    signInDeps,
    applySnapshot: (session, snapshot) => signedInAccount(session).apply(snapshot),
    reload: reloadIfSessionSwitched,
  },
  demo,
  markWalletOpened,
  fixedBugReports: fixedBugReports(demo, network),
})

function webMessaging({
  auth,
  config,
  device,
  demo,
  now,
  seconds,
}: Page): MessagingPort | undefined {
  if (demo.active()) return undefined
  return {
    supported: messagingCapability() === "ok",
    deriveDbKey: () => auth.getDerivedKey("xmtp-store"),
    async createClient(dbEncryptionKey, inbox, signal) {
      const msk = await auth.getSecretKey()
      if (!msk) throw new WalletError("invariant", "no secret key to derive the xmtp identity")
      return WebXmtpClient.create({
        msk,
        dbEncryptionKey,
        env: config.xmtpEnv,
        inbox,
        clock: { now, seconds },
        signal,
      })
    },
    deviceSync: config.xmtpEnv !== "local",
    allowNonContactRequests: () => device.get().allowNonContactRequests,
  }
}

export function webFront(
  page: Page,
  ports: FrontPorts = webPorts(page.demo, page.config.network),
): SessionFront {
  return (core, account, shared) => {
    const front = { messaging: webMessaging(page), ...ports }
    const work = sessionFront(page, front, core, account, shared)
    const { wallet, contractService } = core.deps
    return {
      ...work,
      parts: Object.assign(work.parts, {
        auth: page.auth,
        device: page.device,
        sessionLock: page.sessionLock,
        signup: page.signup,
        pastUser: page.pastUser,
        claims: page.claims,
        onboardingMock: page.onboardingMock,
        demoDepositAddress: page.demoDepositAddress,
        backupPasskeyDeps: { add: buildBackupAddDeps, flow: buildBackupFlowDeps },
        contractAddresses: contractAddresses(page.query, { contractService, wallet }),
      }),
    }
  }
}

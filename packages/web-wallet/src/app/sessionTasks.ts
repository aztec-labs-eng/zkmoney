/**
 * The web's part of a session: wallet-features' `sessionFront` over the page, with what only the
 * web has and the parts it types itself. `openSession` takes it through its deps, so `session/`
 * imports no feature.
 */
import type { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { MessagingPort } from "@obsidion/wallet-features/flows/contacts/inbox"
import { sessionFront, type FrontPorts } from "@obsidion/wallet-features/flows/sessionFront"
import type { SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import type { DemoMode } from "../dev/demoFlag"
import { fixedBugReports } from "../lib/feedback"
import { cardArtifactSource } from "./cardArtifacts"
import { contractAddresses } from "../session/contractAddresses"
import { signedInAccount } from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { markWalletOpened } from "../platform/storage/deviceKeys"
import { messagingCapability } from "../platform/xmtp/messagingCapability"
import { WebXmtpClient } from "../platform/xmtp/WebXmtpClient"
import { buildBackupAddDeps, buildBackupFlowDeps } from "./backupPasskeyRuntime"
import type { Page } from "./sessionDeps"
import { signInDeps } from "./signInDeps"

/** What only the web has, which the shared front reads: the web runs every Task group. */
export const webPorts = (demo: Pick<DemoMode, "active">, network: Network): FrontPorts => ({
  catchUp: {
    signInDeps,
    applySnapshot: (session, snapshot) => signedInAccount(session).apply(snapshot),
    reload: reloadIfSessionSwitched,
  },
  demo,
  markWalletOpened,
  fixedBugReports: fixedBugReports(demo, network),
  cardArtifact: cardArtifactSource(),
})

/**
 * The account's XMTP client over the page's keys, network and settings. Demo mode has no network
 * identity to register, so it runs no messaging and its views show the seeded stores as they are.
 */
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
    // No history server on `local`.
    deviceSync: config.xmtpEnv !== "local",
    allowNonContactRequests: () => device.get().allowNonContactRequests,
  }
}

/** Builds the web's part of each session over `page`, with `ports`, and adds the parts the web types. */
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
      // Assigned, not spread: a spread would read every part the shared front builds on its first read.
      parts: Object.assign(work.parts, {
        auth: page.auth,
        device: page.device,
        sessionLock: page.sessionLock,
        signup: page.signup,
        pastUser: page.pastUser,
        claims: page.claims,
        onboardingMock: page.onboardingMock,
        demoDepositAddress: page.demoDepositAddress,
        /** The backup passkey's add and rotation deps, over the web's passkey and links. */
        backupPasskeyDeps: { add: buildBackupAddDeps, flow: buildBackupFlowDeps },
        /** The contracts the settings list, read while a view subscribes. */
        contractAddresses: contractAddresses(page.query, { contractService, wallet }),
      }),
    }
  }
}

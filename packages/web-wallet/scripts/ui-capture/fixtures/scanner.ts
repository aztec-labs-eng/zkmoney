import {
  CONNECT_FORMAT_VERSION,
  STAGE_NOTHING,
  WalletError,
  buildHandshakeLink,
  deriveBootstrapKey,
  encodeInline,
} from "@obsidion/front-core"
import { decodePaylinkInline, encodePaylinkInline } from "@obsidion/sdk"
import { captureSession } from "./control"
import { demoClaimFragments } from "../../../src/dev/demoFixtures"
import { entryPath } from "./data"
import { seedRegistration } from "./registration-seed"
import { saveIdentity } from "../../../src/session/account"

/** Test-only corpus through production encoders. It does not register contacts or submit funds. */
export async function scannerCorpus() {
  const session = captureSession()
  const masterSecret = await session.auth.getSecretKey()
  if (!masterSecret) throw new Error("Seed the local demo wallet first")
  // The capture profile retires a link from another rollup, and a demo link names rollup 1.
  const paylink = encodePaylinkInline({
    ...decodePaylinkInline(demoClaimFragments().direct),
    rollupVersion: Number(session.page.config.profileRollupVersion),
  })
  // A link is complete before its deposit lands, so the prepared form is the same fragment.
  const preparedPaylink = decodePaylinkInline(paylink)
  return {
    connect: buildHandshakeLink(
      `https://${"preview".repeat(9)}.${"branch".repeat(10)}.zk.money`,
      encodeInline({
        version: `${CONNECT_FORMAT_VERSION}:${session.page.config.network}`,
        kind: "handshake",
        xmtpHandle: deriveBootstrapKey(masterSecret).address,
        uuid: "00000000-0000-4000-8000-000000000001",
        time: Date.now(),
        tag: "a".repeat(31),
        l2Address: `0x${"17".repeat(32)}`,
      }),
    ),
    paylink: `/link#${paylink}`,
    preparedPaylink: `/link#${encodePaylinkInline(preparedPaylink)}`,
    request: entryPath("request"),
  }
}
export async function scannerContacts() {
  return (await captureSession().contacts?.all()) ?? []
}

/** A wallet the scanner stays hidden for: one with no tag, or one whose tag is still registering. */
export async function seedScannerGuard(state: "nameless" | "pending") {
  const session = captureSession()
  if (state === "pending") return seedRegistration(session, "awaiting")
  const identity = session.identity.get().value
  if (!identity) throw new WalletError("invariant", "Seed the local demo wallet first")
  await saveIdentity(
    session.page,
    { address: identity.address, claimedAt: identity.claimedAt },
    STAGE_NOTHING,
  )
}

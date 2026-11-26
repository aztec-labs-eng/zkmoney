import { writeFileSync } from "node:fs"
import { assertWebPasskeyBuild } from "../../web-wallet/src/platform/auth/passkey/rules/relyingParty.ts"

const pageHostname = process.env.DESKTOP_PAGE_HOSTNAME
if (!pageHostname) throw new Error("DESKTOP_PAGE_HOSTNAME is required")
const passkeyRpId = assertWebPasskeyBuild({
  ...process.env,
  VITE_WALLET_URL: `https://${pageHostname}`,
})
writeFileSync(
  new URL("../build-meta.json", import.meta.url),
  JSON.stringify(
    {
      builtAt: new Date().toISOString(),
      bakedNodeUrl: process.env.VITE_NODE_URL,
      pageHostname,
      passkeyRpId,
    },
    null,
    2,
  ) + "\n",
)

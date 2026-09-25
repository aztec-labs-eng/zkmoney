import { createKmsAccount } from "@obsidion/service-runtime/signers/kmsAccount"
import { resolveKmsRegion } from "./region.js"

const keyArn = process.argv[2]
if (!keyArn) {
  console.error("Usage: pnpm address <kms-key-arn-or-id>")
  process.exit(1)
}

const account = await createKmsAccount({ keyArn, region: resolveKmsRegion(keyArn) })
console.log(account.address)

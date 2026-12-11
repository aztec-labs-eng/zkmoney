import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"

const WEB = "packages/tooling/deployctl/bash/web"
const REPOSITORY = resolve(import.meta.dirname, "../../../..")

const cases: { args: string[]; says: RegExp }[] = [
  { args: ["prod", "wallet-pr-7"], says: /previews are hosted on staging and dev only/ },
  {
    args: ["dev", "wallet-pr-7", "--prod-backed"],
    says: /prod-backed previews are hosted on staging only/,
  },
  // Past the host check, the empty repository stops at the missing bundle.
  { args: ["dev", "wallet-pr-7"], says: /no packages\/web-wallet\/dist\/index\.html/ },
  { args: ["staging", "wallet-pr-7"], says: /no packages\/web-wallet\/dist\/index\.html/ },
  {
    args: ["staging", "wallet-pr-7", "--prod-backed"],
    says: /no packages\/web-wallet\/dist\/index\.html/,
  },
]

test("a preview publishes to staging or dev, and a prod-backed one to staging only", () => {
  for (const { args, says } of cases) {
    const root = mkdtempSync(join(tmpdir(), "publish-preview-"))
    try {
      // The script runs from the repository root it sits in, so it gets an empty one.
      mkdirSync(join(root, WEB), { recursive: true })
      cpSync(
        join(REPOSITORY, WEB, "publish_wallet_bundle.sh"),
        join(root, WEB, "publish_wallet_bundle.sh"),
      )
      mkdirSync(join(root, "bin"))
      writeFileSync(
        join(root, "bin", "aws"),
        `#!/bin/sh\ntouch ${JSON.stringify(join(root, "aws-called"))}\n`,
      )
      chmodSync(join(root, "bin", "aws"), 0o755)
      const published = spawnSync("bash", [join(root, WEB, "publish_wallet_bundle.sh"), ...args], {
        env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}` },
        cwd: root,
        encoding: "utf8",
      })
      assert.equal(published.status, 1, args.join(" "))
      assert.match(published.stderr, says, args.join(" "))
      assert.equal(existsSync(join(root, "aws-called")), false, args.join(" "))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

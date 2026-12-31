// Runs the Swift tests in modules/wallet-engine/ios/Tests: the native module's logic that needs
// Foundation alone. They run with `swift test` where Swift is installed, as on a Mac with Xcode,
// and otherwise in Docker's swift:6.0-noble image. Each source file a test needs is listed here.
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ios = join(dirname(fileURLToPath(import.meta.url)), "../modules/wallet-engine/ios")
const sources = [
  "AppVersion.swift",
  "AppearanceChoice.swift",
  "KeptAccount.swift",
  "KeychainVault.swift",
  "LaunchHold.swift",
  "LinkInbox.swift",
  "PasskeyLeave.swift",
  "PasskeyRetry.swift",
  "PhoneKeyAnswer.swift",
  "PhoneKeySlot.swift",
  "RememberedAccount.swift",
  "SecurityKeyPasskeys.swift",
  "SignatureWindow.swift",
  "TransferCheckSeal.swift",
]

const has = (command) => spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0
const swift = has("swift")
if (!swift && !has("docker")) {
  console.error("test:swift needs Swift (Xcode on a Mac) or Docker, and this machine has neither.")
  process.exit(1)
}

const pkg = mkdtempSync(join(tmpdir(), "wallet-engine-swift-"))
try {
  mkdirSync(join(pkg, "Sources/WalletEngine"), { recursive: true })
  for (const file of sources) cpSync(join(ios, file), join(pkg, "Sources/WalletEngine", file))
  cpSync(join(ios, "Tests"), join(pkg, "Tests/WalletEngineTests"), { recursive: true })
  writeFileSync(
    join(pkg, "Package.swift"),
    `// swift-tools-version:5.9
import PackageDescription

let package = Package(
  name: "WalletEngine",
  platforms: [.macOS(.v13)],
  targets: [
    .target(name: "WalletEngine"),
    .testTarget(name: "WalletEngineTests", dependencies: ["WalletEngine"]),
  ]
)
`,
  )
  const tests = readdirSync(join(pkg, "Tests/WalletEngineTests")).length
  console.log(`Testing ${sources.length} source file(s) with ${tests} test file(s)`)
  if (swift) execFileSync("swift", ["test"], { cwd: pkg, stdio: "inherit" })
  else
    execFileSync(
      "docker",
      // A copy inside the container, so the build it leaves is not root's on this machine.
      [
        "run",
        "--rm",
        "-v",
        `${pkg}:/src:ro`,
        "swift:6.0-noble",
        "sh",
        "-c",
        "cp -R /src /pkg && cd /pkg && swift test",
      ],
      { stdio: "inherit" },
    )
} finally {
  rmSync(pkg, { recursive: true, force: true })
}

#!/usr/bin/env node
"use strict"

// Downloads the Tor Expert Bundle pinned in package.json `torBundle`, verifies its SHA-256 and
// unpacks the client binary, its libraries and the GeoIP files to tor/<platform>-<arch>/.
//
//   node scripts/fetch-tor.js                    # this machine's platform and arch
//   node scripts/fetch-tor.js darwin-arm64 darwin-x64
//   node scripts/fetch-tor.js all

const childProcess = require("node:child_process")
const crypto = require("node:crypto")
const fs = require("node:fs")
const https = require("node:https")
const os = require("node:os")
const path = require("node:path")
const { binaryName, bundleKey } = require("../src/tor")

const ROOT = path.resolve(__dirname, "..")

// Node platform-arch → the Tor Project's bundle name.
const BUNDLE_NAMES = Object.freeze({
  "darwin-arm64": "macos-aarch64",
  "darwin-x64": "macos-x86_64",
  "win32-x64": "windows-x86_64",
  "linux-x64": "linux-x86_64",
})

// dist.torproject.org keeps only current releases; older ones move to the archive.
const MIRRORS = [
  "https://dist.torproject.org/torbrowser",
  "https://archive.torproject.org/tor-package-archive/torbrowser",
]

function readPin(root = ROOT) {
  const pin = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).torBundle
  if (!pin || typeof pin.version !== "string" || typeof pin.sha256 !== "object") {
    throw new Error("package.json has no torBundle { version, sha256 } pin")
  }
  return pin
}

function bundleFileName(version, target) {
  const name = BUNDLE_NAMES[target]
  if (!name) {
    throw new Error(
      `No Tor bundle for ${target}; supported: ${Object.keys(BUNDLE_NAMES).join(", ")}`,
    )
  }
  return `tor-expert-bundle-${name}-${version}.tar.gz`
}

function bundleUrls(version, target) {
  return MIRRORS.map((base) => `${base}/${version}/${bundleFileName(version, target)}`)
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex")
}

function checkPinnedDigest(expected) {
  if (!/^[0-9a-f]{64}$/.test(expected ?? "")) {
    throw new Error(`Pinned SHA-256 is not a hex digest: ${String(expected)}`)
  }
}

function verifySha256(filePath, expected) {
  checkPinnedDigest(expected)
  const actual = sha256File(filePath)
  if (actual !== expected) {
    throw new Error(
      `SHA-256 mismatch for ${path.basename(filePath)}: expected ${expected}, got ${actual}`,
    )
  }
}

const IDLE_TIMEOUT_MS = 30_000

function download(url, destination, { redirects = 5, idleTimeoutMs = IDLE_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        let next = null
        try {
          next = new URL(res.headers.location, url)
        } catch {
          reject(new Error(`GET ${url}: bad redirect ${res.headers.location}`))
          return
        }
        if (next.protocol !== "https:") {
          reject(new Error(`GET ${url}: refusing a non-https redirect to ${next.href}`))
        } else if (redirects <= 0) {
          reject(new Error(`GET ${url}: too many redirects`))
        } else {
          resolve(download(next.href, destination, { redirects: redirects - 1, idleTimeoutMs }))
        }
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`GET ${url}: HTTP ${res.statusCode}`))
        return
      }
      out = fs.createWriteStream(destination)
      res.pipe(out)
      out.on("finish", () => out.close(resolve))
      out.on("error", fail)
      res.on("error", fail)
      res.on("aborted", () => fail(new Error(`GET ${url}: connection closed mid-download`)))
    })
    let out = null
    const fail = (error) => {
      out?.destroy()
      reject(error)
    }
    // Socket idle time: covers the connect, the wait for headers and any stall in the body.
    req.setTimeout(idleTimeoutMs, () => {
      req.destroy(new Error(`GET ${url}: no data for ${idleTimeoutMs / 1000} s`))
    })
    req.on("error", fail)
  })
}

// What tor/<target>/ must hold: the client, the libraries it loads, GeoIP and the licenses of
// what it ships (the macOS and Linux clients link the system zlib).
function bundleFiles(platform) {
  const libraries = {
    darwin: ["libevent-2.1.7.dylib"],
    linux: ["libevent-2.1.so.7", "libssl.so.3", "libcrypto.so.3"],
    win32: [],
  }[platform]
  if (!libraries) throw new Error(`No Tor bundle layout for ${platform}`)
  const licenses = ["tor.txt", "openssl.txt", "libevent.txt"]
  if (platform === "win32") licenses.push("zlib.txt")
  return [
    binaryName(platform),
    ...libraries,
    "geoip",
    "geoip6",
    ...licenses.map((name) => `licenses/${name}`),
  ]
}

// Keeps the client and what it loads; drops pluggable transports and tor-gencert.
function installBundle(extractedDir, outDir, target) {
  const platform = target.split("-")[0]
  const torDir = path.join(extractedDir, "tor")
  const binary = binaryName(platform)
  if (!fs.existsSync(path.join(torDir, binary))) {
    throw new Error(`Bundle has no tor/${binary}`)
  }
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(path.join(outDir, "licenses"), { recursive: true })
  const executables = []
  for (const entry of fs.readdirSync(torDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith("tor-gencert")) continue
    fs.copyFileSync(path.join(torDir, entry.name), path.join(outDir, entry.name))
    executables.push(entry.name)
  }
  for (const file of bundleFiles(platform)) {
    if (fs.existsSync(path.join(outDir, file))) continue
    const source = file.startsWith("licenses/")
      ? `docs/${path.basename(file)}`
      : `data/${path.basename(file)}`
    if (!fs.existsSync(path.join(extractedDir, source))) {
      throw new Error(`Bundle has no ${file.startsWith("lib") ? `tor/${file}` : source}`)
    }
    fs.copyFileSync(path.join(extractedDir, source), path.join(outDir, file))
  }
  // The archive's owner-only modes would lock out other users of an installed app.
  if (platform !== "win32") {
    for (const file of new Set([...bundleFiles(platform), ...executables])) {
      const data = file.startsWith("geoip") || file.startsWith("licenses/")
      fs.chmodSync(path.join(outDir, file), data ? 0o644 : 0o755)
    }
  }
  // The bundle's macOS signatures are invalid once the dylib path is rewritten, and macOS kills
  // the process. An ad-hoc signature runs it unpackaged; electron-builder re-signs a release.
  if (platform === "darwin" && process.platform === "darwin") {
    const files = fs.readdirSync(outDir).filter((name) => name === binary || name.endsWith(".dylib"))
    childProcess.execFileSync("codesign", ["--force", "--sign", "-", ...files], { cwd: outDir })
  }
}

function stampPath(outDir) {
  return path.join(outDir, ".bundle.json")
}

function isCurrent(outDir, version, sha256) {
  try {
    const stamp = JSON.parse(fs.readFileSync(stampPath(outDir), "utf8"))
    return stamp.version === version && stamp.sha256 === sha256
  } catch {
    return false
  }
}

async function fetchTor(target, { root = ROOT, pin = readPin(root) } = {}) {
  const fileName = bundleFileName(pin.version, target)
  const expected = pin.sha256[target]
  checkPinnedDigest(expected)
  const outDir = path.join(root, "tor", target)
  if (isCurrent(outDir, pin.version, expected)) {
    console.log(`fetch-tor: ${target} ${pin.version} already present`)
    return outDir
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-tor-"))
  try {
    const archive = path.join(work, fileName)
    let lastError = null
    for (const url of bundleUrls(pin.version, target)) {
      try {
        console.log(`fetch-tor: ${url}`)
        await download(url, archive)
        lastError = null
        break
      } catch (error) {
        lastError = error
      }
    }
    if (lastError) throw lastError
    verifySha256(archive, expected)
    const extracted = path.join(work, "extracted")
    fs.mkdirSync(extracted)
    // Relative: Git Bash's GNU tar reads `C:\…` as a remote host.
    childProcess.execFileSync("tar", ["-xzf", path.relative(extracted, archive)], {
      cwd: extracted,
    })
    installBundle(extracted, outDir, target)
    fs.writeFileSync(
      stampPath(outDir),
      JSON.stringify({ version: pin.version, sha256: expected }, null, 2) + "\n",
    )
    console.log(`fetch-tor: ${target} ${pin.version} → ${path.relative(root, outDir)}`)
    return outDir
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

function targetsFrom(args) {
  if (args.length === 0) return [bundleKey()]
  if (args.includes("all")) return Object.keys(BUNDLE_NAMES)
  return args
}

if (require.main === module) {
  ;(async () => {
    for (const target of targetsFrom(process.argv.slice(2))) await fetchTor(target)
  })().catch((error) => {
    console.error(`fetch-tor: ${error.message}`)
    process.exit(1)
  })
}

module.exports = {
  BUNDLE_NAMES,
  bundleFileName,
  bundleFiles,
  download,
  bundleUrls,
  fetchTor,
  installBundle,
  isCurrent,
  readPin,
  targetsFrom,
  verifySha256,
}

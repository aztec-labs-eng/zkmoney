"use strict"

const fs = require("node:fs")
const path = require("node:path")
const { app, dialog } = require("electron")
const {
  chromeNotFoundMessage,
  findChrome,
  buildChromeArguments,
  launchChrome,
} = require("./chrome")
const { loadConfig } = require("./config")
const { createLocalHttpsServer, listenOnLoopback } = require("./server")
const { loadOrCreateCertificate } = require("./tls")

let localServer = null
let chromeProcess = null
let quitting = false

function resourceRoot() {
  // app.getAppPath() resolves to the project root in development and app.asar when packaged.
  return app.getAppPath()
}

// web/ ships via electron-builder extraResources (on disk, outside asar) so the 94MB
// bundle streams with plain fs instead of asar's buffering shim.
function webRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "web")
    : path.join(app.getAppPath(), "web")
}

async function showFatalError(title, error) {
  const message = error instanceof Error ? error.message : String(error)
  await dialog.showMessageBox({
    type: "error",
    title,
    message,
    detail: message,
  })
}

async function stopEverything() {
  if (quitting) {
    return
  }
  quitting = true

  if (chromeProcess && !chromeProcess.killed) {
    chromeProcess.kill("SIGTERM")
  }

  if (localServer) {
    await new Promise((resolve) => localServer.close(resolve))
  }
}

async function start() {
  const root = resourceRoot()
  const config = loadConfig(root)
  const chromePath = findChrome()

  if (!chromePath) {
    throw new Error(chromeNotFoundMessage())
  }

  const servedRoot = webRoot()
  if (!fs.existsSync(path.join(servedRoot, "index.html"))) {
    throw new Error(`No wallet bundle at ${servedRoot} — run scripts/build-web.sh first.`)
  }

  const userDataPath = app.getPath("userData")
  const tlsDirectory = path.join(userDataPath, "TLS")
  const profilePath = path.join(userDataPath, config.profileDirectoryName)
  fs.mkdirSync(profilePath, { recursive: true, mode: 0o700 })

  const tls = loadOrCreateCertificate({
    hostname: config.hostname,
    certificateDays: config.certificateDays,
    tlsDirectory,
  })

  localServer = createLocalHttpsServer({
    hostname: config.hostname,
    webRoot: servedRoot,
    certPem: tls.certPem,
    keyPem: tls.keyPem,
    contentSecurityPolicy: config.contentSecurityPolicy,
    spaFallback: config.spaFallback,
    proxies: config.proxies,
  })

  const localPort = await listenOnLoopback(localServer, config.localPort)
  const chromeArguments = buildChromeArguments({
    hostname: config.hostname,
    localPort,
    spkiSha256: tls.spkiSha256,
    profilePath,
    startPath: config.startPath,
    windowMode: config.windowMode,
    includeTestTypeFlag: config.includeTestTypeFlag,
  })

  chromeProcess = launchChrome(chromePath, chromeArguments)

  chromeProcess.once("error", async (error) => {
    await showFatalError("Unable to launch Chrome", error)
    await stopEverything()
    app.quit()
  })

  chromeProcess.once("exit", async () => {
    await stopEverything()
    app.quit()
  })
}

// One instance only: the wallet's OPFS store takes an exclusive per-origin lock (one
// PXE page at a time), and two launchers would race on the TLS dir and Chrome profile.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("before-quit", () => {
    void stopEverything()
  })

  app.whenReady().then(async () => {
    try {
      await start()
    } catch (error) {
      await showFatalError("zk.money Desktop could not start", error)
      await stopEverything()
      app.quit()
    }
  })
}

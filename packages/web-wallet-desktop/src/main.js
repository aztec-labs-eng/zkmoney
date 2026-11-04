"use strict"

const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const { app, dialog, Menu, Tray, nativeImage, shell } = require("electron")
const {
  chromeNotFoundMessage,
  findChrome,
  buildChromeArguments,
  launchChrome,
} = require("./chrome")
const {
  injectedEndpoints,
  loadConfig,
  loadEndpoints,
  saveEndpoints,
  settingsPageState,
  settingsSaveValues,
  torEnabled,
  torLaunch,
  updateEndpoints,
} = require("./config")
const { createL1SubmitBridge } = require("./l1SubmitBridge")
const { renderL1SubmitPage, renderL1SubmitGonePage } = require("./l1SubmitPage")
const {
  L1_SUBMIT_PATH,
  SETTINGS_PATH,
  createL1SubmitHttpServer,
  createLocalHttpsServer,
  listenOnLoopback,
} = require("./server")
const { PROBE_TOR_TIMEOUT_MS, probeConfigProfile } = require("./probe")
const { createIsolatingProxy, createNodeProxy, createTorRoute, torFetch } = require("./proxy")
const { loadOrCreateCertificate } = require("./tls")
const {
  BOOTSTRAP_TIMEOUT_MS,
  binaryName,
  bundleKey,
  createTorRestarter,
  createTorStatus,
  freeLoopbackPort,
  startTor,
} = require("./tor")
const { createWalletSession } = require("./walletSession")

let localServer = null
let l1SubmitServer = null
let l1Proxy = null
let nodeProxy = null
let torRoute = null
let walletSession = null
let tor = null
let quitting = false
// The launcher starts again once it has quit.
let restartRequested = false
// Set when the saved setting is what turned Tor on: saves it off. The Tor error dialog offers it.
let turnTorOff = null
// Module-scope so the tray isn't garbage-collected (a GC'd Tray vanishes from the bar).
let tray = null

function resourceRoot() {
  // app.getAppPath() resolves to the project root in development and app.asar when packaged.
  return app.getAppPath()
}

// Ships via electron-builder extraResources (on disk, outside asar) so the 94MB
// bundle streams with plain fs instead of asar's buffering shim.
function packagedResource(name) {
  return app.isPackaged ? path.join(process.resourcesPath, name) : path.join(app.getAppPath(), name)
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

  walletSession?.stop()

  if (tor) {
    await tor.stop()
    tor = null
  }

  if (tray) {
    tray.destroy()
    tray = null
  }

  if (localServer) {
    await new Promise((resolve) => localServer.close(resolve))
  }

  if (l1SubmitServer) {
    await new Promise((resolve) => l1SubmitServer.close(resolve))
  }

  l1Proxy?.destroy()
  nodeProxy?.destroy()
  torRoute?.destroy()
}

function readJsonResource(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return null
  }
}

// build-meta.json: when the bundle was built.
// web/build-target.json: the wallet build's own record of the profile it baked.
function readBuildMeta() {
  return readJsonResource(packagedResource("build-meta.json"))
}

function readBuildTarget() {
  return readJsonResource(path.join(packagedResource("web"), "build-target.json"))
}

// Packaged: resources/tor, this target's bundle only. Development: tor/<platform>-<arch>.
function torDirectory() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "tor")
    : path.join(app.getAppPath(), "tor", bundleKey())
}

// Starts Tor until it bootstraps, asking to retry on a failure. Resolves to the running Tor, or
// null when the user quits. `onExit` runs when a bootstrapped Tor exits on its own.
async function startTorUntilReady({ dataDirectory, socksPort, onProgress, onExit }) {
  const directory = torDirectory()
  for (;;) {
    let instance = null
    try {
      instance = startTor({
        binaryPath: path.join(directory, binaryName()),
        geoipDirectory: directory,
        dataDirectory,
        socksPort,
        bootstrapTimeoutMs: BOOTSTRAP_TIMEOUT_MS,
      })
      tor = instance
      instance.on("progress", onProgress)
      await instance.ready()
      if (!instance.running()) throw new Error("Tor exited as it connected")
      instance.once("exit", () => {
        if (tor === instance) tor = null
        if (!quitting) void onExit()
      })
      return instance
    } catch (error) {
      await instance?.stop()
      if (tor === instance) tor = null
      if (quitting || !(await askToRetryTor(error))) return null
    }
  }
}

// The next launch runs as this one was started, but opens the wallet, not the settings page.
function requestRestart() {
  if (restartRequested) return
  restartRequested = true
  app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== "--settings") })
}

// True when the user picks Retry. Turning Tor off saves the setting and asks for a restart, so the
// caller's quit starts the launcher again without Tor.
async function askToRetryTor(error) {
  if (quitting) return false
  const buttons = turnTorOff ? ["Retry", "Turn off Tor and relaunch", "Quit"] : ["Retry", "Quit"]
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: "Tor could not connect",
    message: "zk.money Desktop could not connect to the Tor network.",
    detail: turnTorOff
      ? `${error.message}\n\nRetry, turn Tor off and relaunch without it, or quit and try later.`
      : `${error.message}\n\nRetry, or quit and try later. Tor was turned on outside the settings page (the OBSIDION_TOR_ENABLED environment variable or this build), so only that can turn it off.`,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  })
  if (quitting) return false
  if (response === 0) return true
  if (turnTorOff && response === 1) {
    try {
      turnTorOff()
      requestRestart()
    } catch (saveError) {
      await showFatalError("Tor could not be turned off", saveError)
    }
  }
  return false
}

async function start() {
  const root = resourceRoot()
  const config = loadConfig(root, packagedResource("build-meta.json"))
  const chromePath = findChrome()

  if (!chromePath) {
    throw new Error(chromeNotFoundMessage())
  }

  const servedRoot = packagedResource("web")
  if (!fs.existsSync(path.join(servedRoot, "index.html"))) {
    throw new Error(`No wallet bundle at ${servedRoot} — run scripts/build-web.sh first.`)
  }

  const userDataPath = app.getPath("userData")
  const tlsDirectory = path.join(userDataPath, "TLS")
  const profilePath = path.join(userDataPath, config.profileDirectoryName)
  fs.mkdirSync(profilePath, { recursive: true, mode: 0o700 })

  const buildMeta = readBuildMeta()
  const buildTarget = readBuildTarget()
  // Configuration overrides: env var > endpoints.json (user-data dir) > the build's own profile.
  // A profile URL must have the shape the wallet refuses at boot without, except on sandbox.
  const endpointsFilePath = path.join(userDataPath, "endpoints.json")
  const settingRules = { profileShape: buildTarget?.VITE_NETWORK !== "sandbox" }
  let endpointState = loadEndpoints(endpointsFilePath, settingRules)
  if (endpointState.problems.length) {
    await showFatalError(
      "Ignoring invalid configuration settings",
      endpointState.problems.map((problem) => problem.message).join("\n"),
    )
  }

  // The shipped-configuration switch wins over a profile URL: it boots without
  // fetching, so no URL is consulted. Resolved here once, for the injection, the
  // startup probe and the settings page alike.
  const profileState = () => {
    const override = endpointState.endpoints.bootFromBakedProfile
      ? null
      : endpointState.endpoints.configProfileUrl ?? null
    return {
      url: override ?? buildTarget?.VITE_CONFIG_PROFILE_URL ?? null,
      overridden: override !== null,
      baked: buildTarget?.bakedProfile ?? null,
    }
  }
  let profile = profileState()

  // This launch's Tor; a saved change applies at the next launch. One SOCKS port per launch, so a
  // restarted Tor keeps the port the proxy and Chrome hold.
  const { enabled: torOn, socksPort: torSocksPort } = await torLaunch(
    config,
    endpointState,
    freeLoopbackPort,
  )
  // Off in the file starts the next launch without Tor only when nothing else turns it on.
  if (torOn && endpointState.sources.torEnabled === "file" && !config.tor.enabled) {
    turnTorOff = () => updateEndpoints(endpointsFilePath, { torEnabled: false }, settingRules)
  }

  const tls = loadOrCreateCertificate({
    hostname: config.hostname,
    certificateDays: config.certificateDays,
    tlsDirectory,
  })

  // Settings entry point per platform: Dock menu on macOS, a tray icon in the
  // notification area on Windows/Linux. Failure is tolerable — the probe and the
  // --settings flag still reach the page — so a headless or tray-less environment
  // must not kill the app.
  const useDock = process.platform === "darwin" && Boolean(app.dock)
  try {
    if (!useDock) {
      tray = new Tray(nativeImage.createFromPath(path.join(root, "assets", "tray-icon.png")))
      tray.setToolTip("zk.money Desktop")
      // Windows convention: single-click on the tray icon opens the app's UI.
      tray.on("click", () => walletSession?.openSettings())
    }
  } catch (error) {
    console.warn("settings entry point unavailable:", error.message)
  }

  // Injected into the page with the bridge; gates the L1 proxy.
  const torStatus = createTorStatus({
    enabled: torOn,
    running: () => Boolean(tor?.running()),
  })

  // Tor status on the tray tooltip, or the Dock badge on macOS.
  const showTorStatus = (status) => {
    tray?.setToolTip(status ? `zk.money Desktop — Tor ${status}` : "zk.money Desktop")
    if (useDock) app.dock.setBadge(status && status !== "connected" ? status : "")
  }

  // Before any listener: the wallet never runs with Tor on and not bootstrapped.
  if (torOn) {
    const quit = async () => {
      await stopEverything()
      app.quit()
    }
    const restarter = createTorRestarter({
      restart: () => runTor(),
      askToRetry: askToRetryTor,
      quit,
      isQuitting: () => quitting,
    })
    const torOptions = {
      dataDirectory: path.join(userDataPath, "Tor"),
      socksPort: torSocksPort,
      onProgress: (percent) => showTorStatus(`${percent}%`),
      onExit: () => {
        torStatus.restarting()
        showTorStatus("restarting")
        return restarter.exited()
      },
    }
    const runTor = async () => {
      showTorStatus("0%")
      const started = await startTorUntilReady(torOptions)
      if (!started) {
        await quit()
        return false
      }
      restarter.ready()
      torStatus.connected()
      showTorStatus("connected")
      return true
    }
    if (!(await runTor())) return
  }

  const settingsToken = crypto.randomBytes(16).toString("hex")
  // Set by a settings relaunch that changes Tor: the wallet's Chrome closes, then the launcher.
  let restartOnClose = false
  let localPort = null
  // { state, detail, overridden, bakedExpired } from the startup profile probe; null when no URL
  // is known.
  let profileProbe = null

  const walletOrigin = () =>
    config.hostname === "localhost"
      ? `https://localhost:${localPort}`
      : `https://${config.hostname}`

  const settings = {
    token: settingsToken,
    state: () =>
      settingsPageState({
        token: settingsToken,
        endpointState,
        builtAt: buildMeta?.builtAt,
        profile,
        profileProbe,
        tor: { saved: torEnabled(config, endpointState), running: torOn, state: torStatus.state() },
      }),
    save: async (body) => {
      saveEndpoints(
        endpointsFilePath,
        settingsSaveValues(endpointsFilePath, body, endpointState, settingRules),
        settingRules,
      )
      endpointState = loadEndpoints(endpointsFilePath, settingRules)
      profile = profileState()
    },
    // Tor starts before the local server listens, so a changed Tor setting restarts the launcher.
    relaunch: async () => {
      if (torEnabled(config, endpointState) === torOn) return walletSession.relaunch()
      restartOnClose = true
      let status
      try {
        status = await walletSession.close()
      } finally {
        // Only a close this call started may restart the launcher.
        restartOnClose = status === "accepted"
      }
      return status === "accepted" ? "restarting" : status
    },
  }

  // L1 submit bridge: the wallet prepares an L1 transaction; the helper page —
  // opened in the user's DEFAULT browser, where their EVM wallet extension
  // lives — submits it. Plain-HTTP loopback listener (see server.js).
  const l1Bridge = createL1SubmitBridge()
  l1SubmitServer = createL1SubmitHttpServer({
    bridge: l1Bridge,
    renderPage: renderL1SubmitPage,
    renderGonePage: renderL1SubmitGonePage,
  })
  const l1SubmitPort = await listenOnLoopback(l1SubmitServer)

  // The wallet's `default` L1 upstream: the RPC URL the bundle was built with.
  l1Proxy = createIsolatingProxy({
    socksPort: torSocksPort,
    password: crypto.randomBytes(16).toString("hex"),
    defaultUpstream: buildMeta?.bakedL1RpcUrl ?? null,
    torUp: torStatus.up,
  })
  // The page always names its node.
  nodeProxy = createNodeProxy({
    socksPort: torSocksPort,
    password: crypto.randomBytes(16).toString("hex"),
    torUp: torStatus.up,
  })
  // The launcher's own requests: the configured proxies and the profile probe.
  torRoute = createTorRoute({ socksPort: torSocksPort, torUp: torStatus.up })

  localServer = createLocalHttpsServer({
    hostname: config.hostname,
    webRoot: servedRoot,
    certPem: tls.certPem,
    keyPem: tls.keyPem,
    contentSecurityPolicy: config.contentSecurityPolicy,
    spaFallback: config.spaFallback,
    proxies: config.proxies,
    injectEndpoints: () => injectedEndpoints(endpointState.endpoints),
    // `recheck`: this launcher asks the wallet page to approve each send (see l1SubmitBridge.js).
    // `l1-proxy`: L1 RPC goes through /svc/l1/<group>. `node-proxy`: Aztec node RPC can go through
    // /svc/node/<group>. `tor`: the Tor setting is on.
    injectBridge: () => ({
      l1SubmitPath: L1_SUBMIT_PATH,
      settingsPath: SETTINGS_PATH,
      capabilities: ["recheck", "l1-proxy", "node-proxy", ...(torOn ? ["tor"] : [])],
      tor: { state: torStatus.state() },
    }),
    l1Proxy,
    nodeProxy,
    torRoute,
    l1Submit: {
      create: (body) => l1Bridge.create(body),
      get: (id) => l1Bridge.get(id),
      resolveCheck: (id, body) => l1Bridge.resolveCheck(id, body),
      submitUrl: (id) => `http://127.0.0.1:${l1SubmitPort}/submit/${id}`,
      openSubmitPage: (id) => shell.openExternal(`http://127.0.0.1:${l1SubmitPort}/submit/${id}`),
    },
    settings,
    // Inside the asar when packaged; fs reads through Electron's asar shim.
    launcherAssets: {
      "/favicon.ico": {
        filePath: path.join(root, "assets", "favicon.svg"),
        contentType: "image/svg+xml; charset=utf-8",
      },
      "/favicon.svg": {
        filePath: path.join(root, "assets", "favicon.svg"),
        contentType: "image/svg+xml; charset=utf-8",
      },
    },
  })

  localPort = await listenOnLoopback(localServer, config.localPort)

  // Probes the configuration profile and picks where the wallet opens: the settings
  // page when the wallet would refuse to boot, else the normal start path. Runs at
  // every launch, a relaunch from the settings page included, so a saved value that
  // is still bad lands back on the page with the verdict, not on the wallet's boot
  // error. The outage flow needs no user knowledge of the page's existence.
  const chooseStartPath = async () => {
    const probeOptions = torRoute
      ? { fetchImpl: torFetch(torRoute), timeoutMs: PROBE_TOR_TIMEOUT_MS }
      : {}
    const profileVerdict = profile.url
      ? await probeConfigProfile(profile.url, probeOptions)
      : null
    // The automatic fallback runs the shipped copy through the same expiry check as
    // a served document, so an expired copy is as good as none.
    const bakedExpired =
      typeof profile.baked?.expiresAt === "string" &&
      Date.parse(profile.baked.expiresAt) <= Date.now()
    profileProbe = profileVerdict
      ? { ...profileVerdict, overridden: profile.overridden, bakedExpired }
      : null
    // The wallet refuses a rejected document, and an unreachable one with no usable
    // baked copy to fall back on. With the shipped-configuration setting on it boots
    // regardless, so only the settings page (not the start path) shows the verdict.
    const profileBlocksBoot =
      profileProbe !== null &&
      !endpointState.endpoints.bootFromBakedProfile &&
      (profileProbe.state === "rejected" ||
        (profileProbe.state === "unreachable" && (profile.baked === null || bakedExpired)))
    return profileBlocksBoot ? SETTINGS_PATH : config.startPath
  }

  const renderSettingsMenu = (enabled) => {
    try {
      const settingsMenu = Menu.buildFromTemplate([
        { label: "Endpoint Settings…", enabled, click: () => walletSession.openSettings() },
      ])
      if (useDock) {
        app.dock.setMenu(settingsMenu)
      } else if (tray) {
        tray.setContextMenu(settingsMenu)
      }
    } catch (error) {
      console.warn("settings entry point unavailable:", error.message)
    }
  }

  walletSession = createWalletSession({
    spawnWallet: (startPath) =>
      launchChrome(
        chromePath,
        buildChromeArguments({
          hostname: config.hostname,
          localPort,
          spkiSha256: tls.spkiSha256,
          profilePath,
          startPath,
          windowMode: config.windowMode,
          includeTestTypeFlag: config.includeTestTypeFlag,
          torSocksPort,
          devtoolsPipe: true,
        }),
      ),
    // Spawning Chrome again with the same profile hands the URL to the already-running
    // instance and exits, so the settings window is an extra window of the wallet's Chrome,
    // and closing it doesn't quit the app. Safe alongside the wallet — the settings page
    // never touches the PXE's OPFS lock.
    spawnSettingsWindow: () =>
      launchChrome(
        chromePath,
        buildChromeArguments({
          hostname: config.hostname,
          localPort,
          spkiSha256: tls.spkiSha256,
          profilePath,
          startPath: SETTINGS_PATH,
          windowMode: "app",
          includeTestTypeFlag: config.includeTestTypeFlag,
          torSocksPort,
        }),
      ),
    chooseStartPath,
    onMenuChange: renderSettingsMenu,
    onSpawnError: async (error) => {
      await showFatalError("Unable to launch Chrome", error)
      await stopEverything()
      app.quit()
    },
    onClosed: async () => {
      if (restartOnClose) requestRestart()
      await stopEverything()
      app.quit()
    },
    isQuitting: () => quitting,
  })

  renderSettingsMenu(false)

  // An invalid setting opens the page too, on a cold start only: it names the value that was
  // ignored, and a bad saved file is repaired by saving the page. A relaunch goes by the probe
  // alone, so an environment value the page cannot fix does not trap the user there.
  const startPath = await chooseStartPath()
  const startAtSettings = endpointState.problems.length > 0 || process.argv.includes("--settings")
  walletSession.launch(startAtSettings ? SETTINGS_PATH : startPath)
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

"use strict"

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

// One entry per text setting (the flag renders separately); mirrors SETTING_KEYS in config.js.
// A field shows its built-in value as the placeholder where the launcher knows it, and `placeholder`
// where it does not. The enclave is the routine second case: a tier build dials the address inside
// zk.money's configuration, which the wallet resolves at runtime.
const FIELDS = Object.freeze([
  {
    key: "l1RpcUrl",
    label: "Ethereum RPC URL",
    hint: "How the wallet reads Ethereum. Any provider's endpoint works, including one you pay for.",
    envName: "OBSIDION_L1_RPC_URL",
    type: "url",
    placeholder: "Leave blank to use the address built into the app",
  },
  {
    key: "nodeUrl",
    label: "Aztec node URL",
    hint:
      "How the wallet reads the Aztec Network and sends transactions. Any node serving the same " +
      "network works.",
    envName: "OBSIDION_NODE_URL",
    type: "url",
    placeholder: "Leave blank to use the address built into the app",
  },
  {
    key: "nodeApiKey",
    label: "Aztec node API key",
    hint: "Only needed if the node above asks for one.",
    envName: "OBSIDION_NODE_API_KEY",
    type: "text",
    placeholder: "Leave blank if your node needs no key",
  },
  {
    key: "enclaveUrl",
    label: "Enclave URL",
    hint: "The Oxide enclave that co-signs your sends and withdrawals. Any registered enclave works.",
    envName: "OBSIDION_ENCLAVE_TARGET",
    type: "url",
    placeholder: "Leave blank to use the address in zk.money's configuration",
  },
])

// The configuration source, rendered as its own section: the profile URL carries a
// fund-loss warning, and the switch below it is the safe answer to the same outage.
const PROFILE_URL = Object.freeze({
  key: "configProfileUrl",
  envName: "OBSIDION_CONFIG_PROFILE_URL",
})

const FLAG = Object.freeze({
  key: "bootFromBakedProfile",
  envName: "OBSIDION_BOOT_FROM_BAKED_PROFILE",
})

const ENV_NAMES = Object.fromEntries([...FIELDS, PROFILE_URL, FLAG].map((f) => [f.key, f.envName]))

function formatDate(value) {
  if (!value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime())
    ? String(value)
    : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
}

function envWarning(envName) {
  return `<div class="hint err">The <code>${envName}</code> environment variable is set and overrides
  whatever is saved here.</div>`
}

/**
 * The endpoint-settings page served at /desktop-settings. Pure HTML string —
 * shipped by the desktop package, independent of the wallet bundle, so it stays
 * reachable when the wallet itself cannot boot. The one-time token gates the
 * mutation endpoints (wallet-origin scripts must not be able to rewrite endpoints).
 */
function renderSettingsPage({
  token,
  endpoints,
  sources,
  // [{ key, source, message }] — settings that failed validation at startup and were ignored.
  problems = [],
  build,
  // { url, overridden, baked } — the configuration URL in force, whether it is the user's, and
  // the stamp of the copy this build shipped with (null if none).
  profile = { url: null, overridden: false, baked: null },
  probeFailure,
  // { state, detail, url, overridden, bakedExpired } from the startup profile probe; null when it
  // did not run.
  profileProbe = null,
  defaults = {},
}) {
  const fieldsHtml = FIELDS.map((field) => {
    const value = endpoints[field.key] ?? ""
    const placeholder = defaults[field.key] ? `${defaults[field.key]} (default)` : field.placeholder
    // The env var outranks anything saved here — without a warning, a save that
    // silently doesn't take effect is undebuggable.
    return `
<label for="${field.key}">${escapeHtml(field.label)}</label>
<div class="hint">${field.hint}</div>
<input type="${field.type}" id="${
      field.key
    }" data-endpoint autocomplete="off" spellcheck="false" placeholder="${escapeHtml(
      placeholder,
    )}" value="${escapeHtml(value)}">
${sources[field.key] === "env" ? envWarning(field.envName) : ""}`
  }).join("\n")

  const builtLine = formatDate(build?.builtAt) ?? "unknown"
  const baked = profile.baked
  const bakedLine = baked
    ? `version ${escapeHtml(baked.current)}, published ${escapeHtml(
        formatDate(baked.publishedAt),
      )}` + (baked.expiresAt ? `, expires ${escapeHtml(formatDate(baked.expiresAt))}` : "")
    : "none in this build"
  const flagOn = endpoints[FLAG.key] === true

  const banners = []
  for (const problem of problems) {
    if (problem.key === null) {
      banners.push(`<div class="banner">
  The saved settings could not be read (${escapeHtml(problem.message)}). Saving this page replaces
  them.
</div>`)
    } else if (problem.source === "env") {
      banners.push(`<div class="banner">
  The <code>${escapeHtml(ENV_NAMES[problem.key])}</code> environment variable holds an invalid value
  and was ignored: ${escapeHtml(problem.message)}.
</div>`)
    } else {
      banners.push(`<div class="banner">
  A saved setting is invalid and was ignored: ${escapeHtml(problem.message)}. Saving this page
  replaces it.
</div>`)
    }
  }
  if (probeFailure) {
    banners.push(`<div class="banner">
  The Ethereum connection did not answer when the app started. It is set by
  ${escapeHtml(probeFailure.source)}, at <code>${escapeHtml(probeFailure.url)}</code>. Enter a
  working address below, or clear the field to go back to the built-in one, then save and relaunch.
</div>`)
  }
  // Names whatever served the configuration, so the copy stays true under an override.
  const profileSource = profileProbe?.overridden
    ? "The configuration URL you set"
    : "zk.money's configuration service"
  if (profileProbe?.state === "rejected" && flagOn) {
    banners.push(`<div class="banner info">
  ${profileSource} did not provide a usable configuration when the app started
  (${escapeHtml(profileProbe.detail)}). It is being ignored while
  <strong>Shipped configuration</strong> is on, and the wallet is running on the shipped copy.
</div>`)
  } else if (profileProbe?.state === "rejected" && profileProbe.overridden) {
    banners.push(`<div class="banner">
  ${profileSource} did not provide a usable configuration when the app started
  (${escapeHtml(profileProbe.detail)}), so the wallet cannot start. Correct or clear the URL below
  and relaunch.
</div>`)
  } else if (profileProbe?.state === "rejected") {
    banners.push(`<div class="banner">
  ${profileSource} did not provide a usable configuration when the app started
  (${escapeHtml(profileProbe.detail)}), so the wallet cannot start. First check for a newer release
  of zk.money Desktop: this is what an out-of-date app sees once zk.money has moved on. If there is
  none because zk.money has shut down, turn on <strong>Shipped configuration</strong> below and
  relaunch.
</div>`)
  } else if (profileProbe?.state === "unreachable" && !baked) {
    banners.push(`<div class="banner">
  ${profileSource} could not be reached when the app started (${escapeHtml(profileProbe.detail)}),
  and this build carries no shipped configuration to fall back on. The wallet cannot start until it
  answers.
</div>`)
  } else if (profileProbe?.state === "unreachable" && profileProbe.bakedExpired && !flagOn) {
    banners.push(`<div class="banner">
  ${profileSource} could not be reached when the app started (${escapeHtml(profileProbe.detail)}),
  and the shipped copy has expired, so the wallet cannot start on its own. Check for a newer release
  of zk.money Desktop.
</div>`)
  } else if (profileProbe?.state === "ok" && flagOn) {
    banners.push(`<div class="banner info">
  ${profileSource} answered normally when the app started. Turn
  <strong>Shipped configuration</strong> off and relaunch to go back to it.
</div>`)
  }
  const banner = banners.join("\n")

  const profileUrlValue = endpoints[PROFILE_URL.key] ?? ""
  const sourceHtml = `
<h2>Contract configuration</h2>
<div class="hint">
  The configuration is the list of contracts the wallet sends funds to. The app fetches it from
  zk.money each time it starts, unless it's overridden by the settings below.
</div>

<table>
  <tr><td>Bundle built</td><td>${escapeHtml(builtLine)}</td></tr>
  <tr><td>Shipped configuration</td><td>${bakedLine}</td></tr>
  <tr><td>Configuration in use</td><td>${
    flagOn
      ? "shipped configuration"
      : `<code>${escapeHtml(profile.url ?? "")}</code>${
          profile.overridden ? " (your override)" : ""
        }`
  }</td></tr>
</table>

<label for="${PROFILE_URL.key}">Configuration URL</label>
<div class="hint">
  Where the app fetches that list. Leave it blank to use zk.money's. Set a URL here only once
  zk.money's own is gone for good and someone you trust publishes a replacement.
</div>
<input type="url" id="${
    PROFILE_URL.key
  }" data-endpoint autocomplete="off" spellcheck="false" placeholder="${escapeHtml(
    !profile.overridden && profile.url
      ? `${profile.url} (default)`
      : "Leave blank to use zk.money's own address",
  )}" value="${escapeHtml(profileUrlValue)}">
<div class="danger">
  <strong>Only use a URL you are sure of.</strong> The document at that URL decides which contracts
  the wallet sends funds to, so one written by an attacker points the wallet at contracts the
  attacker controls, and funds sent to them are gone.
  <br><br>Never use a URL a stranger sent you, and treat a message saying the wallet is broken and
  offering a URL as an attack. If zk.money is simply down, you do not need this field: the app falls
  back to its shipped copy on its own.
</div>
${sources[PROFILE_URL.key] === "env" ? envWarning(PROFILE_URL.envName) : ""}
${
  flagOn && profileUrlValue
    ? `<div class="hint">
  Ignored while <strong>Shipped configuration</strong> is on, because that setting starts the wallet
  without fetching anything.
</div>`
    : ""
}

<h3>Shipped configuration</h3>
<div class="hint">
  Every release carries a copy of zk.money's configuration as it was when that release was built.
  The app falls back to that copy on its own whenever zk.money cannot be reached.
</div>
<label class="switch"><input type="checkbox" id="${FLAG.key}" data-flag${flagOn ? " checked" : ""}${
    baked ? "" : " disabled"
  }> Use the shipped copy, whatever the live service says</label>
<div class="hint warn">
  You only need this when zk.money no longer serves its configuration. The app opens this page and
  says so when that happens.
  <br>If a newer release of zk.money Desktop exists, install it instead: zk.money has moved to
  new contracts and this app is out of date.
  <br>On the shipped copy the wallet uses the contracts from
  ${escapeHtml(formatDate(baked?.publishedAt) ?? "the release date")}. If zk.money has moved since,
  transactions may fail, deposits can land in a retired portal, and if those contracts were retired
  for a fault your funds could be exposed. Confirm through a source you trust before sending funds.
</div>
${sources[FLAG.key] === "env" ? envWarning(FLAG.envName) : ""}
`

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<title>zk.money Desktop — endpoint settings</title>
<style>
  /* Tokens copied from @obsidion/web-ds (design-system/src/styles/styles.css) —
     this page is standalone HTML served by the launcher and can't import the
     package, so keep the values in sync by hand. Dark-only, like the DS. */
  @font-face {
    /* Mirrors design-system/fonts/fonts.css; the launcher serves the same TTF. */
    font-family: "Sen";
    src: url("/desktop-assets/Sen-VariableFont.ttf") format("truetype-variations");
    font-weight: 400 800;
    font-style: normal;
    font-display: swap;
  }
  :root {
    color-scheme: dark;
    --surface-canvas: #181818;
    --surface-card: rgba(255, 255, 255, 0.05);
    --surface-faint: rgba(255, 255, 255, 0.03);
    --surface-pink: rgba(230, 101, 126, 0.1);
    --text-primary: #fdfdfd;
    --text-secondary: #bfc2d7;
    --accent-green: #56e79d;
    --accent-pink: #fe708b;
    --border-hairline: rgba(255, 255, 255, 0.08);
    --gradient-brand: linear-gradient(90deg, #a000ff 0%, #0099ff 100%);
    --radius-12: 12px;
    --radius-full: 9999px;
    --font-body: "Sen", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  body {
    font: 15px/1.5 var(--font-body);
    background: var(--surface-canvas);
    color: var(--text-primary);
    max-width: 640px; margin: 3rem auto; padding: 0 1rem 3rem;
  }
  h1 { font-size: 1.3rem; font-weight: 600; }
  .banner {
    background: var(--surface-pink); color: var(--accent-pink);
    border: 1px solid var(--accent-pink);
    padding: .75rem 1rem; border-radius: var(--radius-12); margin-bottom: 1.5rem;
  }
  label { display: block; font-weight: 600; margin: 1.5rem 0 .15rem; }
  h2 { font-size: 1.05rem; font-weight: 600; margin: 2.5rem 0 .35rem; }
  h3 { font-size: .95rem; font-weight: 600; margin: 2rem 0 .35rem; }
  .danger {
    background: var(--surface-pink); color: var(--text-primary);
    border: 1px solid var(--accent-pink);
    padding: .75rem 1rem; border-radius: var(--radius-12);
    margin: .5rem 0 .35rem; font-size: .85rem; line-height: 1.5;
  }
  .danger strong { color: var(--accent-pink); }
  .banner.info {
    background: var(--surface-card); color: var(--text-primary);
    border-color: var(--border-hairline);
  }
  input[data-endpoint] {
    width: 100%; box-sizing: border-box;
    padding: .6rem .75rem; font: inherit;
    background: var(--surface-faint); color: var(--text-primary);
    border: 1px solid var(--border-hairline); border-radius: var(--radius-12);
  }
  input[data-endpoint]:focus { outline: none; border-color: #ad33ff; }
  input[data-endpoint]::placeholder { color: var(--text-secondary); opacity: .55; }
  label.switch {
    display: flex; gap: .6rem; align-items: flex-start;
    margin: 1rem 0 .35rem; font-weight: 600; cursor: pointer;
  }
  label.switch input { margin-top: .3rem; accent-color: #ad33ff; }
  .hint { font-size: .85rem; color: var(--text-secondary); margin-bottom: .35rem; }
  .hint.err { color: var(--accent-pink); }
  .hint.warn { color: var(--accent-gold, #e6b656); }
  .row { margin-top: 1.75rem; display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; }
  .row + .row { margin-top: .5rem; }
  .row + .hint { margin-top: .25rem; }
  button {
    font: inherit; font-weight: 600; cursor: pointer;
    padding: .55rem 1.4rem; border-radius: var(--radius-full);
    background: var(--surface-faint); color: var(--text-primary);
    border: 1px solid var(--border-hairline);
  }
  button:hover { background: var(--surface-card); }
  button.primary { background: var(--gradient-brand); border: none; color: #fff; }
  button.primary:hover { filter: brightness(1.1); }
  button.primary:disabled {
    /* DS disabled recipe (.zkm-primary-btn--disabled): brand gradient at 30% over #1a1a1a */
    background: linear-gradient(90deg, rgba(160, 0, 255, 0.3) 0%, rgba(0, 153, 255, 0.3) 100%), #1a1a1a;
    color: rgba(255, 255, 255, 0.5);
    cursor: default; filter: none;
  }
  button.text {
    background: none; border: none; color: var(--text-secondary);
    font-weight: 400; padding: .55rem .5rem;
  }
  button.text:hover { color: var(--text-primary); text-decoration: underline; background: none; }
  #status { font-size: .9rem; }
  .ok { color: var(--accent-green); } .err { color: var(--accent-pink); }
  table { border-collapse: collapse; margin: 1rem 0 .5rem; font-size: .85rem; width: 100%; }
  td { padding: .4rem .5rem; border-top: 1px solid var(--border-hairline); vertical-align: top; }
  td:first-child { font-weight: 600; white-space: nowrap; }
  code {
    word-break: break-all; font-size: .9em;
    background: var(--surface-card); padding: .08em .35em; border-radius: 4px;
  }
</style>
</head>
<body>
<h1>zk.money Desktop — endpoint settings</h1>
${banner}
<p>
  Settings apply to this computer only and survive app updates. Leave a field blank to use the value
  built into the app.
</p>
${fieldsHtml}
${sourceHtml}

<div class="row">
  <button id="reset" class="text">Reset all to defaults</button>
</div>
<div class="hint">Reset only clears the fields. Nothing changes until you save and relaunch.</div>
<div class="row">
  <button id="relaunch" class="primary">Save &amp; relaunch wallet</button>
  <span id="status"></span>
</div>

<script>
const token = ${JSON.stringify(token)}
const statusEl = document.getElementById("status")
const inputs = () => Array.from(document.querySelectorAll("input[data-endpoint]"))
const flag = document.querySelector("input[data-flag]")
async function post(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, ...body }),
  })
  if (!response.ok) throw new Error((await response.text()) || response.statusText)
  return response
}
// Clears the fields only — nothing is stored until Save & relaunch.
document.getElementById("reset").addEventListener("click", () => {
  inputs().forEach((input) => { input.value = "" })
  flag.checked = false
  statusEl.textContent = ""
  statusEl.className = ""
})
// The relaunch kills every window of the wallet's Chrome — this page included —
// so there is no success state to render: disable the button and only come back
// (re-enabled, with the error shown) if saving or relaunching fails.
document.getElementById("relaunch").addEventListener("click", async (event) => {
  const button = event.currentTarget
  button.disabled = true
  statusEl.textContent = ""
  statusEl.className = ""
  try {
    const values = Object.fromEntries(inputs().map((input) => [input.id, input.value]))
    values[flag.id] = flag.checked
    await post("/desktop-settings/save", values)
    await post("/desktop-settings/relaunch", {})
  } catch (error) {
    statusEl.textContent = String(error.message || error)
    statusEl.className = "err"
    button.disabled = false
  }
})
</script>
</body>
</html>
`
}

module.exports = { renderSettingsPage }

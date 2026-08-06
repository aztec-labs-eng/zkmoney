/**
 * The X callback's storage contract, plus a bundle-free rendering of the page that fulfils it.
 *
 * The popup arrives here straight from x.com, so it carries none of the credentials the basic-auth
 * gate accepts. The gate serves this page in place of the SPA route rather than challenging it: the
 * callback document is the only thing that publishes `code`/`state` and starts the beacon, and a
 * document that needs `/assets/*` to boot can do neither while those assets are still gated — the
 * opener would then see no beacon at all and wait out its full timeout.
 *
 * Dependency-free and inline for the same reason: it has to render from edge middleware and run
 * with nothing else fetched.
 */

/** Where X returns the user; must match `OXIDE_ACCOUNT_X_REDIRECT_URI` on the service exactly. */
export const X_CALLBACK_PATH = "/auth/x/callback"

/** Where the callback leaves `code`/`state`, and the beacon's last timestamp. */
export const X_RELAY_RESULT_KEY = "obsidion-x-callback"
export const X_RELAY_ALIVE_KEY = "obsidion-x-callback-alive"

export const X_RELAY_BEAT_INTERVAL_MS = 400

/**
 * The relay page as a standalone HTML document: publish the query, then beat until the window goes
 * away. Publishing precedes the first beat so a beacon the opener can see always has a result
 * behind it.
 */
export function renderXCallbackPage(): string {
  const resultKey = JSON.stringify(X_RELAY_RESULT_KEY)
  const aliveKey = JSON.stringify(X_RELAY_ALIVE_KEY)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Finishing sign-in</title>
<style>
body{margin:0;padding:24px;text-align:center;font:14px/1.5 system-ui,sans-serif;color:#6b7280}
</style>
</head>
<body>
<p id="status">Finishing sign-in&hellip;</p>
<script>
(function () {
  var params = new URLSearchParams(location.search)
  var code = params.get("code") || undefined
  try {
    localStorage.setItem(${resultKey}, JSON.stringify({
      code: code,
      state: params.get("state") || undefined,
      // X reports a refusal (or a cancelled consent) here rather than with a code.
      error: params.get("error") || (code ? undefined : "no authorization code"),
    }))
    var beat = function () { localStorage.setItem(${aliveKey}, String(Date.now())) }
    beat()
    setInterval(beat, ${X_RELAY_BEAT_INTERVAL_MS})
  } catch (err) {
    // Storage denied (partitioned or blocked) leaves the opener to time out — nothing here can
    // reach it, COOP having severed the opener handle.
  }
  window.close()
  document.getElementById("status").textContent = "Sign-in complete \\u2014 you can close this window."
})()
</script>
</body>
</html>
`
}

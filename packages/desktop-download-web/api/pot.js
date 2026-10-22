// The X share page for a pot: its link arrives as `?f=`, so nothing about a pot is committed here.
const TITLE = "See how much this pot has raised"
const DESCRIPTION = "Tap to watch the total climb live, then chip in privately with zk.money. Your gift stays private."

export default function handler(req, res) {
  const f = String(req.query.f ?? "")
  if (!/^[A-Za-z0-9_-]{16,4096}$/.test(f)) {
    res.status(400).send("This pot link couldn't be read.")
    return
  }
  const origin = `https://${req.headers["x-forwarded-host"] ?? req.headers.host}`
  const player = `${origin}/xcard/pot/index.html?f=${f}`
  const image = `${origin}/xcard/og.png`
  res.setHeader("content-type", "text/html; charset=utf-8")
  res.setHeader("cache-control", "public, max-age=300")
  res.send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${TITLE}</title>
    <meta name="description" content="${DESCRIPTION}" />
    <meta name="twitter:card" content="player" />
    <meta name="twitter:site" content="@zk_money" />
    <meta name="twitter:title" content="${TITLE}" />
    <meta name="twitter:description" content="${DESCRIPTION}" />
    <meta name="twitter:player" content="${player}" />
    <meta name="twitter:player:width" content="480" />
    <meta name="twitter:player:height" content="480" />
    <meta name="twitter:image" content="${image}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${origin}/api/pot?f=${f}" />
    <meta property="og:title" content="${TITLE}" />
    <meta property="og:description" content="${DESCRIPTION}" />
    <meta property="og:image" content="${image}" />
    <style>
      html, body { margin: 0; min-height: 100%; background: #070707; display: grid; place-items: center; }
      iframe { width: 480px; height: 480px; max-width: 100vw; border: 0; }
    </style>
  </head>
  <body>
    <iframe src="${player}" title="zk.money pot"></iframe>
  </body>
</html>`)
}

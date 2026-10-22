// Writes the X share page for one pot: `node xcard-pot-src/share.mjs <pot link> [title]`, from packages/desktop-download-web.
// The link may be a wallet /link#… URL, a card ?f=… URL or the bare fragment. The page carries the pot's view key, so
// commit it only for a pot whose history may be public.
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import path from "node:path"

const HOST = "https://desktop-download-web-pr-2796-zkpassport.vercel.app"
const DESCRIPTION =
  "Tap to watch the total climb live, then chip in privately with zk.money. Your gift stays private."

const [input, title = "See how much this pot has raised"] = process.argv.slice(2)
const f = (input ?? "").replace(/^.*[#?](f=)?/, "")
if (!/^[A-Za-z0-9_-]{16,4096}$/.test(f)) {
  console.error("usage: node xcard-pot-src/share.mjs <pot link> [title]")
  process.exit(1)
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
const name = `share-${createHash("sha256").update(f).digest("hex").slice(0, 8)}.html`
const page = `${HOST}/xcard/${name}`
const player = `${HOST}/xcard/pot/index.html?f=${f}`
const image = `${HOST}/xcard/og.png`
const t = esc(title)

writeFileSync(
  path.join(import.meta.dirname, "../public/xcard", name),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${t}</title>
    <meta name="description" content="${DESCRIPTION}" />
    <meta name="twitter:card" content="player" />
    <meta name="twitter:site" content="@zk_money" />
    <meta name="twitter:title" content="${t}" />
    <meta name="twitter:description" content="${DESCRIPTION}" />
    <meta name="twitter:player" content="${player}" />
    <meta name="twitter:player:width" content="480" />
    <meta name="twitter:player:height" content="480" />
    <meta name="twitter:image" content="${image}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${page}" />
    <meta property="og:title" content="${t}" />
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
</html>
`,
)
console.log(`public/xcard/${name}\n${page}`)

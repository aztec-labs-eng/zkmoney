/**
 * /d?to=<address>&title=<title>[&terms=<url>] (vercel.json rewrites it here): the donation sits in
 * the query, which X's crawler sees. The page names the card X frames as a Player Card, and embeds it
 * for a person with a link to finish in zk.money. It imports only its own directory: `vercel build`
 * compiles it from the deploy's trusted checkout, so the card and the wallet check the link in full.
 */
// Vercel runs each file as Node ESM, which needs the extension.
import copy from "./_donation-card.copy.js"

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
/** The SDK caps a title at 31 bytes and terms at 300; these caps only bound what is templated. */
const MAX_TITLE = 64
const MAX_TERMS = 300
const AMOUNT = /^\d{1,9}$/
const PR_ALIAS = /^desktop-download-web-pr-(\d+)-/

type Env = Record<string, string | undefined>

/** The wallet that confirms a donation, for this page and the card's build (no host): the override, a PR preview's own wallet, or production's. */
export function walletOriginFor(host: string, env: Env): string {
  if (env.XCARD_WALLET_ORIGIN) return env.XCARD_WALLET_ORIGIN.replace(/\/$/, "")
  const pr = PR_ALIAS.exec(host)?.[1] ?? (env.VERCEL_GIT_PULL_REQUEST_ID || env.XCARD_PR_NUMBER)
  return pr && /^\d+$/.test(pr)
    ? `https://wallet-pr-${pr}.preview.zk.money`
    : "https://wallet.zk.money"
}

const ENTITIES: Record<string, string> = { "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" }
/** `text` safe inside a double-quoted attribute or as element text. */
const attr = (text: string) => text.replace(/[&"<>]/g, (char) => ENTITIES[char]!)

/** The link's own fields from `query`, or undefined when its address or title can't be one. */
export function donationQuery(query: URLSearchParams): URLSearchParams | undefined {
  const to = query.get("to") ?? ""
  const title = query.get("title") ?? ""
  const terms = query.get("terms") ?? ""
  if (!ADDRESS.test(to) || !title || title.length > MAX_TITLE) return undefined
  const link = new URLSearchParams({ to, title })
  if (terms && terms.length <= MAX_TERMS) link.set("terms", terms)
  return link
}

export function donationPage(
  origin: string,
  wallet: string,
  link: URLSearchParams,
  amount?: string,
): string {
  const whole = amount && AMOUNT.test(amount) ? amount : undefined
  const query = `${link}${whole ? `&amount=${whole}` : ""}`
  const player = `${origin}/xcard/donate/?${query}`
  const image = `${origin}/xcard/donate-poster.png`
  const open = `${wallet}/d?${query}`
  const meta = (key: string, value: string) =>
    `<meta ${key.startsWith("og:") ? "property" : "name"}="${attr(key)}" content="${attr(
      value,
    )}" />`
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${attr(copy.title)}</title>
    ${meta("description", copy.description)}
    ${meta("og:type", "website")}
    ${meta("og:site_name", "zk.money")}
    ${meta("og:title", copy.title)}
    ${meta("og:description", copy.description)}
    ${meta("og:url", `${origin}/d?${link}`)}
    ${meta("og:image", image)}
    ${meta("twitter:card", "player")}
    ${meta("twitter:site", "@zk_money")}
    ${meta("twitter:title", copy.title)}
    ${meta("twitter:description", copy.description)}
    ${meta("twitter:image", image)}
    ${meta("twitter:player", player)}
    ${meta("twitter:player:width", "480")}
    ${meta("twitter:player:height", "480")}
    <style>
      html, body { margin: 0; min-height: 100%; background: #070707; color: #fdfdfd; font-family: system-ui, sans-serif; }
      main { min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 20px; padding: 24px; box-sizing: border-box; }
      iframe { width: 480px; height: 480px; max-width: calc(100vw - 32px); max-height: calc(100vw - 32px); border: 0; border-radius: 20px; }
      a { display: inline-flex; align-items: center; justify-content: center; height: 48px; padding: 0 28px; border-radius: 999px; background: #ffffff1a; border: 1px solid #ffffff24; color: #fdfdfd; font-weight: 700; font-size: 16px; text-decoration: none; }
    </style>
  </head>
  <body>
    <main>
      <iframe src="${attr(player)}" title="${attr(copy.title)}"></iframe>
      <a href="${attr(open)}" target="_blank" rel="noopener noreferrer">${attr(copy.open)}</a>
    </main>
  </body>
</html>
`
}

export function GET(request: Request): Response {
  const url = new URL(request.url)
  const link = donationQuery(url.searchParams)
  if (!link) return new Response("Not found", { status: 404 })
  const body = donationPage(
    `https://${url.host}`,
    walletOriginFor(url.host, process.env),
    link,
    url.searchParams.get("amount") ?? undefined,
  )
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  })
}

/** GET's status and headers with no body: link crawlers check a page with HEAD before reading it. */
export function HEAD(request: Request): Response {
  const { status, headers } = GET(request)
  return new Response(null, { status, headers })
}

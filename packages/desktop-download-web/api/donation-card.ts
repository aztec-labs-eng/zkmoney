/**
 * The page a donation link opens on this host, /d/<code> (vercel.json rewrites it here). X's crawler
 * never sees a fragment, so the code is in the path, and the page names the card X frames for it as a
 * Player Card. A person sees the same card, embedded at 480×480, with a link to finish in zk.money.
 *
 * Self-contained on purpose: `vercel build` compiles this file from the deploy's trusted checkout.
 */

/** A short link's fragment (the SDK's encodeLinkFragment): base64url, capped before it is templated. */
export const DONATION_CODE = /^[A-Za-z0-9_-]{16,64}$/
const AMOUNT = /^\d{1,9}$/
const PR_ALIAS = /^desktop-download-web-pr-(\d+)-/

const TITLE = "Donate privately with zk.money"
const DESCRIPTION = "Donate from your zk.money balance. Private by default."
const OPEN = "Open in zk.money"

type Env = Record<string, string | undefined>

/** The wallet that confirms a donation: a PR preview's own wallet preview, else production's. */
export function walletOriginFor(host: string, env: Env): string {
  if (env.XCARD_WALLET_ORIGIN) return env.XCARD_WALLET_ORIGIN.replace(/\/$/, "")
  const pr = PR_ALIAS.exec(host)?.[1] ?? env.VERCEL_GIT_PULL_REQUEST_ID
  return pr && /^\d+$/.test(pr)
    ? `https://wallet-pr-${pr}.preview.zk.money`
    : "https://wallet.zk.money"
}

export function donationPage(
  origin: string,
  wallet: string,
  code: string,
  amount?: string,
): string {
  const query = amount && AMOUNT.test(amount) ? `&amount=${amount}` : ""
  const player = `${origin}/xcard/donate/?d=${code}${query}`
  const image = `${origin}/xcard/donate-poster.png`
  const open = `${wallet}/d/${code}${query.replace("&", "?")}`
  const meta = (key: string, value: string) =>
    `<meta ${key.startsWith("og:") ? "property" : "name"}="${key}" content="${value.replace(
      /&/g,
      "&amp;",
    )}" />`
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${TITLE}</title>
    ${meta("description", DESCRIPTION)}
    ${meta("og:type", "website")}
    ${meta("og:site_name", "zk.money")}
    ${meta("og:title", TITLE)}
    ${meta("og:description", DESCRIPTION)}
    ${meta("og:url", `${origin}/d/${code}`)}
    ${meta("og:image", image)}
    ${meta("twitter:card", "player")}
    ${meta("twitter:site", "@zk_money")}
    ${meta("twitter:title", TITLE)}
    ${meta("twitter:description", DESCRIPTION)}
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
      <iframe src="${player.replace(/&/g, "&amp;")}" title="${TITLE}"></iframe>
      <a href="${open.replace(/&/g, "&amp;")}" target="_blank" rel="noopener noreferrer">${OPEN}</a>
    </main>
  </body>
</html>
`
}

export function GET(request: Request): Response {
  const url = new URL(request.url)
  const code = url.searchParams.get("code") ?? ""
  if (!DONATION_CODE.test(code)) return new Response("Not found", { status: 404 })
  const host = url.host
  const body = donationPage(
    `https://${host}`,
    walletOriginFor(host, process.env),
    code,
    url.searchParams.get("amount") ?? undefined,
  )
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  })
}

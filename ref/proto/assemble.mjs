import { readFileSync, writeFileSync } from "node:fs"
const order = ["2-0", "7-0", "34-0", "5F-0", "7C-0", "81-0", "9H-0", "CF-0", "a1KP", "E7-0", "a1LS", "EU-0", "GP-0", "HV-0", "J5-0"]
const ASSETS = { "1ECCM4V4J7SK8ZDTVGENX6ZX1S.png": "/fingerprint.webp", "0Q62PQCGWCS716YJ651SXR90FT.png": "/invest-eth.webp", "3DGGZRDEC0XDS8BQ3QFR8ZG8WA.png": "/oxide-seal.webp", "4TGC23THKFJ1CZ4YXWYMFEFA3H.png": "/app-icon-3d.webp", "6N531HDC9M9WHBVW4BQRWVRNXA.png": "/app-screen.webp", "0BR1GXDQZ4JM557A693T3MRFEJ.png": "/oxide-vault.webp", "6WGFN9JT5FMV2M82YJM5R3FBKD.png": "/phone-lying.webp", "221ET3BVJQY28JN4ZWBNB1YY4S.png": "/dollar-3d.webp", "0YF6C06PK5MKFPC0D01F1EVB57.png": "/app-icon-float.webp" }
const localAssets = (html) => html.replace(/<img\b(?![^>]*\bsrc=)([^>]*)>/g, '<div role="img"$1></div>').replace(/https:\/\/app\.paper\.design\/file-assets\/[^/]+\/([^)"]+)/g, (url, name) => ASSETS[name] ?? url)
const nodeRange = (html, id) => {
  const start = html.indexOf('<div id="' + id + '"')
  if (start < 0) throw new Error("missing " + id)
  const re = /<div\b|<\/div>/g
  re.lastIndex = start
  let depth = 0
  for (let m; (m = re.exec(html)); ) {
    depth += m[0] === "</div>" ? -1 : 1
    if (depth === 0) return [start, re.lastIndex]
  }
  throw new Error("unclosed " + id)
}
const stage = '<div class="stage" id="stage"><canvas id="portal" aria-hidden="true"></canvas></div>'
const heroOf = (html) => {
  const [ss, se] = nodeRange(html, "1P-0")
  return html.slice(0, ss) + stage + html.slice(se)
}
const body = order
  .map((id) => {
    const html = readFileSync("sections/" + id + ".html", "utf8")
    return localAssets(id === "7-0" ? heroOf(html) : html)
  })
  .join("\n")
const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>zk.money · A private wallet for onchain money</title>
    <meta name="description" content="Send and receive with a tag or a link, earn interest on your savings and invest in ether. Private by default." />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Sen:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="/src/style.css" />
  </head>
  <body>
    <header class="topbar" id="topbar" aria-hidden="true"></header>
    <div class="viewport" id="viewport">
      <main class="page" id="page">
${body}
      </main>
    </div>
    <script type="module" src="/src/site.js"></script>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`
writeFileSync("index.html", html)
console.log("index.html", html.length)

const heroHtml = readFileSync("sections/7-0.html", "utf8")
const [gs, ge] = nodeRange(heroHtml, "A-0")
const logo = heroHtml.slice(gs, ge)
const icons = JSON.parse(readFileSync("scripts/early-icons.json", "utf8"))
const icon = (name, size, weight = "regular") =>
  `<svg width="${size}" height="${size}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">${icons[name][weight]}</svg>`
const benefit = (name, title, body) => `
          <li><span class="e-tile">${icon(name, 22)}</span><div><strong>${title}</strong><p>${body}</p></div></li>`
const chips = (name, options) =>
  options.map((o) => `<label class="e-chip"><input type="radio" name="${name}" value="${o}" /><span>${o}</span></label>`).join("")
const REGIONS = [
  "East Asia and Pacific",
  "Europe and Central Asia",
  "Latin America and the Caribbean",
  "Middle East, North Africa, Afghanistan and Pakistan",
  "North America",
  "South Asia",
  "Sub-Saharan Africa",
]
const option = (pick, name, title, body, follow) => `
            <div class="e-option" data-pick="${pick}">
              <label class="e-row">
                <input type="checkbox" name="pick" value="${pick}" />
                <span class="e-tile">${icon(name, 22)}</span>
                <span class="e-text"><strong>${title}</strong><span>${body}</span></span>
                <span class="e-box">${icon("Check", 14, "bold")}</span>
              </label>
              <div class="e-follow" inert><div class="e-follow-in"><div class="e-follow-body">${follow}</div></div></div>
            </div>`
const follow = (name, label, hint, control) => `
                <fieldset class="e-field" data-kind="${name}">
                  <legend class="e-label">${label}${hint ? ` <em>${hint}</em>` : ""}</legend>
                  ${control}
                  <p class="e-error">Pick an answer</p>
                </fieldset>`
const early = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Early access · zk.money</title>
    <meta name="description" content="Join the zk.money list for early access to the mobile app, the zk.money Card and new features." />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Sen:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="/src/early.css" />
  </head>
  <body>
    <header class="e-top">
      <a href="/" class="e-logo" aria-label="zk.money home">${logo}</a>
      <a href="/" class="e-back">Back to zk.money</a>
    </header>
    <main class="e-main">
      <section class="e-head">
        <p class="e-eyebrow">Early access</p>
        <h1>Be first to try what’s next</h1>
        <p class="e-lede">One list for everything new at zk.money. Pick what you want and we’ll email you when it’s ready.</p>
      </section>
      <ul class="e-benefits">${benefit("BellRinging", "First to know", "We email you the day something you picked is ready.")}${benefit("Ticket", "Early invites", "Card invites and new features go to the list first.")}${benefit("ChatsCircle", "Help shape it", "We invite people from the list to short calls about what to build next.")}
      </ul>
      <section class="e-card">
        <form id="join" novalidate>
          <fieldset class="e-field e-picks" data-kind="picks">
            <legend class="e-label">What do you want early access to? <em>Pick one or more</em></legend>
            <div class="e-options">${option("mobile", "DeviceMobile", "Mobile app", "zk.money for iPhone and Android.", follow("phone", "Which phone do you use?", "", `<div class="e-chips">${chips("phone", ["iPhone", "Android"])}</div>`))}${option("card", "CreditCard", "zk.money Card", "Spend your balance anywhere cards are accepted.", follow("region", "Your region", "Invites open region by region", `<div class="e-select"><select class="e-input" name="region" aria-label="Your region"><option value="">Select your region</option>${REGIONS.map((r) => `<option>${r}</option>`).join("")}</select>${icon("CaretDown", 16, "bold")}</div>`))}${option("features", "Sparkle", "New features", "Try them first and tell us what you think.", follow("crypto", "How do you use crypto today?", "", `<div class="e-chips">${chips("crypto", ["A crypto wallet", "An app like Coinbase", "I’m new to crypto"])}</div>`))}
            </div>
            <p class="e-error">Pick at least one</p>
          </fieldset>
          <label class="e-field" data-kind="email">
            <span class="e-label">Email</span>
            <input class="e-input" name="email" type="email" autocomplete="email" placeholder="you@example.com" />
            <span class="e-error">Enter an email address, like you@example.com</span>
          </label>
          <button class="e-btn" type="submit">Join the list</button>
          <p class="e-note">We only email you about what you picked. Unsubscribe anytime.</p>
        </form>
        <div id="joined" class="e-joined" hidden>
          <span class="e-done">${icon("Check", 28, "bold")}</span>
          <h2 tabindex="-1">You joined the list</h2>
          <p class="e-lede">We’ll email <strong id="e-email"></strong> when these are ready.</p>
          <ul id="e-list" class="e-list"></ul>
          <button type="button" id="e-edit" class="e-edit">Change my answers</button>
          <div class="e-today">
            <p>Use zk.money today</p>
            <div class="e-pair">
              <a class="e-btn" href="https://wallet.zk.money" target="_blank" rel="noopener">Open web wallet</a>
              <a class="e-btn is-quiet" href="https://download.zk.money" target="_blank" rel="noopener">Get desktop app</a>
            </div>
          </div>
        </div>
        <template id="e-pick-icons"><span data-pick="mobile">${icon("DeviceMobile", 18)}</span><span data-pick="card">${icon("CreditCard", 18)}</span><span data-pick="features">${icon("Sparkle", 18)}</span></template>
      </section>
    </main>
    <script type="module" src="/src/early.js"></script>
  </body>
</html>
`
writeFileSync("early-access.html", early)
console.log("early-access.html", early.length)

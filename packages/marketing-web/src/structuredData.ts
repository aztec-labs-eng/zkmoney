const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()

/** The FAQ section as schema.org FAQPage, read from the page markup so the visible answers stay the only source. */
export function faqPage(html: string) {
  const items = [
    ...html.matchAll(
      /<details class="faq__item"[^>]*>\s*<summary>([\s\S]*?)<\/summary>\s*<p>([\s\S]*?)<\/p>/g,
    ),
  ]
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": items.map(([, q, a]) => ({
      "@type": "Question",
      "name": decode(q),
      "acceptedAnswer": { "@type": "Answer", "text": decode(a) },
    })),
  }
}

/** The pages search engines should index: the homepage and the waitlist pages. */
const PAGES = ["/", "/waitlist/", "/mobile-app/", "/card/", "/beta/"]

export function sitemap(lastmod: string) {
  const urls = PAGES.map(
    (page) => `  <url>
    <loc>https://zk.money${page}</loc>
    <lastmod>${lastmod}</lastmod>
  </url>`,
  ).join("\n")
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`
}

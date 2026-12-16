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

export function sitemap(lastmod: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://zk.money/</loc>
    <lastmod>${lastmod}</lastmod>
  </url>
</urlset>
`
}

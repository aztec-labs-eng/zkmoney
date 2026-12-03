import { featuresUrlOf } from "@obsidion/config-client/features-url"
import type { HtmlTagDescriptor, Plugin, Rollup } from "vite"
import type { DeviceStorageKey } from "./src/platform/storage/rollupStorage"

/** Where the page's HTML leaves its profile requests for `src/config/profilePrefetch.ts`. */
export const HTML_PREFETCH_GLOBAL = "__profilePrefetch"

/** The previous generation's profile the last served profile named, as `prefetchProfile` keeps it. */
const PREVIOUS_PROFILE: DeviceStorageKey = "webwallet.previous-profile"

/** The modules the boot imports dynamically, in the order it reaches them. */
const BOOT_MODULES = ["/src/main.tsx", "/src/walletBoot.tsx"]

/**
 * Starts the boot's network work from the page's HTML instead of from each module that needs it:
 * the config profile and its features document, which the first screen waits on, the previous
 * generation's profile the last served profile named, which the boot reads next, and the chunks
 * of the modules the boot imports dynamically, which the browser would otherwise only fetch once
 * the module before each had loaded and run. `prefetchProfile` hands each profile response to the
 * boot's first request for it. No profile request on a desktop build, whose launcher may point
 * the boot at another profile.
 */
export function bootPrefetch(env: Record<string, string | undefined>): Plugin {
  const url = env.VITE_CONFIG_PROFILE_URL
  const urls =
    url && env.VITE_DESKTOP_BUILD !== "true"
      ? [url, featuresUrlOf(url)].filter((target) => target !== undefined)
      : []
  // As the config client asks for each, with an abort the boot's deadline reaches. The boot reads
  // a failed request's error; the handler only keeps it from reporting as unhandled before then.
  const script = `globalThis.${HTML_PREFETCH_GLOBAL}=Object.fromEntries(${JSON.stringify(
    urls,
  )}.concat(function(){try{var url=localStorage.getItem(${JSON.stringify(
    PREVIOUS_PROFILE,
  )});return url?[url]:[]}catch(e){return[]}}()).map(function(url){var controller=new AbortController();var response=fetch(url,{headers:{accept:"application/json"},signal:controller.signal});response.catch(function(){});return[url,{response:response,controller:controller}]}))`
  let base = "/"
  return {
    name: "boot-prefetch",
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        const tags: HtmlTagDescriptor[] = urls.length
          ? [{ tag: "script", children: script, injectTo: "head" }]
          : []
        for (const file of bundle ? bootChunks(bundle) : []) {
          tags.push({
            tag: "link",
            attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${file}` },
            injectTo: "head",
          })
        }
        return tags
      },
    },
  }
}

/** The chunks the boot's dynamic imports load, with every chunk they import statically. */
function bootChunks(bundle: Rollup.OutputBundle): string[] {
  const chunks = Object.values(bundle).filter((c): c is Rollup.OutputChunk => c.type === "chunk")
  const byFile = new Map(chunks.map((c) => [c.fileName, c]))
  const files = new Set<string>()
  const add = (chunk: Rollup.OutputChunk) => {
    if (files.has(chunk.fileName)) return
    files.add(chunk.fileName)
    for (const imported of chunk.imports) {
      const next = byFile.get(imported)
      if (next) add(next)
    }
  }
  for (const id of BOOT_MODULES) {
    const chunk = chunks.find((c) => c.facadeModuleId?.endsWith(id))
    if (chunk) add(chunk)
  }
  return [...files]
}

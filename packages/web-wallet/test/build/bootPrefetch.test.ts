// @vitest-environment node
/**
 * The boot's network work starts from the page's HTML: its inline script requests the profile and
 * its features document for `prefetchProfile` to take over, and its links preload the chunks the
 * boot imports dynamically.
 */
import { createContext, runInContext } from "node:vm"
import type { HtmlTagDescriptor, IndexHtmlTransformContext, Rollup } from "vite"
import { describe, expect, it, vi } from "vitest"
import { bootPrefetch } from "../../bootPrefetch"
import { prefetchProfile } from "../../src/config/profilePrefetch"

const URL = "https://cdn.example.test/profiles/v6/current.json"
const FEATURES_URL = "https://cdn.example.test/features/v6/current.json"
const env = { VITE_CONFIG_PROFILE_URL: URL }

type Handler = (html: string, ctx: Partial<IndexHtmlTransformContext>) => HtmlTagDescriptor[]
const tagsOf = (plugin: ReturnType<typeof bootPrefetch>, bundle?: Rollup.OutputBundle) => {
  ;(plugin.configResolved as (config: { base: string }) => void)({ base: "/" })
  const hook = plugin.transformIndexHtml as { handler: Handler }
  return hook.handler("", bundle ? { bundle } : {})
}

const chunk = (fileName: string, imports: string[], facadeModuleId: string | null = null) =>
  ({ type: "chunk", fileName, imports, facadeModuleId } as unknown as Rollup.OutputChunk)

describe("bootPrefetch", () => {
  it("starts the profile requests from the HTML, and the boot takes them over", async () => {
    const [script] = tagsOf(bootPrefetch(env))
    const fetch = vi.fn(async (url: string) => new Response(url))
    const page = createContext({ fetch, AbortController })
    runInContext(script!.children as string, page)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([URL, FEATURES_URL])

    const profileFetch = prefetchProfile(env, page.__profilePrefetch)!
    for (const url of [URL, FEATURES_URL]) expect(await (await profileFetch(url)).text()).toBe(url)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("starts the previous generation's profile the last profile named, and the boot takes it over", async () => {
    const previous = "https://cdn.example.test/profiles/v5/0.1.0.json"
    const [script] = tagsOf(bootPrefetch(env))
    const fetch = vi.fn(async (url: string) =>
      url === URL
        ? new Response(JSON.stringify({ shared: { previousGenerationProfile: previous } }))
        : new Response(url),
    )
    const stash = { get: () => previous, set: vi.fn(), remove: vi.fn() }
    const page = createContext({ fetch, AbortController, localStorage: { getItem: stash.get } })
    runInContext(script!.children as string, page)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([URL, FEATURES_URL, previous])

    const profileFetch = prefetchProfile(env, page.__profilePrefetch, stash)!
    await (await profileFetch(URL)).json()
    expect(await (await profileFetch(previous)).text()).toBe(previous)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it("requests no profile on a desktop build, whose launcher may name another", () => {
    expect(tagsOf(bootPrefetch({ ...env, VITE_DESKTOP_BUILD: "true" }))).toEqual([])
  })

  it("preloads the chunks of the boot's dynamic imports and every chunk they import", () => {
    const bundle = Object.fromEntries(
      [
        chunk("assets/index.js", ["assets/shared.js"], "/app/src/boot.tsx"),
        chunk("assets/main.js", ["assets/shared.js", "assets/react.js"], "/app/src/main.tsx"),
        chunk(
          "assets/walletBoot.js",
          ["assets/react.js", "assets/engine.js"],
          "/app/src/walletBoot.tsx",
        ),
        chunk("assets/shared.js", []),
        chunk("assets/react.js", []),
        chunk("assets/engine.js", []),
        chunk("assets/desktopSettings.js", ["assets/react.js"], "/app/src/desktopSettings.tsx"),
      ].map((c) => [c.fileName, c]),
    )
    const preloaded = tagsOf(bootPrefetch({}), bundle).map((tag) => tag.attrs?.href)
    expect(preloaded.sort()).toEqual(
      ["main", "shared", "react", "walletBoot", "engine"]
        .map((name) => `/assets/${name}.js`)
        .sort(),
    )
  })
})

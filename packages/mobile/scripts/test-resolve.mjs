// The app's tests run under Node with no install. Node reads `@obsidion/wallet-features/<path>` from
// the package's TypeScript, as the app's tsconfig paths and Metro's `source` condition do, and
// resolves wallet-features' relative imports, which leave out the `.ts`, as Metro does.
import { registerHooks } from "node:module"

const name = "@obsidion/wallet-features/"
const src = new URL("../../wallet-features/src/", import.meta.url).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(name))
      return nextResolve(`${src}${specifier.slice(name.length)}.ts`, context)
    if (
      context.parentURL?.startsWith(src) &&
      /^\.\.?\//.test(specifier) &&
      !specifier.endsWith(".ts")
    )
      return nextResolve(`${specifier}.ts`, context)
    return nextResolve(specifier, context)
  },
})

// The app's tests run under Node, which reads neither wallet-features' `source` condition nor its
// relative imports, which leave out the `.ts`, and CI runs them with no install. So Node reads
// `@obsidion/wallet-features/<path>` from the package's TypeScript, as the app's tsconfig paths and
// Metro do, and adds the `.ts` to a relative import inside it, as Metro does.
import { registerHooks } from "node:module"

const name = "@obsidion/wallet-features/"
const src = new URL("../../wallet-features/src/", import.meta.url).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(name))
      return nextResolve(`${src}${specifier.slice(name.length)}.ts`, context)
    if (specifier.startsWith(".") && context.parentURL?.startsWith(src))
      return nextResolve(`${specifier}.ts`, context)
    return nextResolve(specifier, context)
  },
})

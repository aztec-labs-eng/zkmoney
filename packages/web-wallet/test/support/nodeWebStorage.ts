/** An empty Web Storage, as jsdom gives a suite. */
function memoryWebStorage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key),
    clear: () => items.clear(),
  }
}

/**
 * Gives a node suite the Web Storage jsdom gives every other, so a device-key or tab-stash read
 * finds an empty one instead of logging that there is none.
 */
export function installNodeWebStorage(): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    if (typeof globalThis[name] === "undefined") globalThis[name] = memoryWebStorage()
  }
}

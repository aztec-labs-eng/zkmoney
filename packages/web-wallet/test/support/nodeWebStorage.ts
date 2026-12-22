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

export function installNodeWebStorage(): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    if (typeof globalThis[name] === "undefined") globalThis[name] = memoryWebStorage()
  }
}

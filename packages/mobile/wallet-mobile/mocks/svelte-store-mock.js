// Mock for svelte/store to handle React Native compatibility
// Provides basic reactive store functionality similar to Svelte stores

class WritableStore {
  constructor(value) {
    this.value = value
    this.subscribers = new Set()
  }

  subscribe(callback) {
    this.subscribers.add(callback)
    callback(this.value) // Call immediately with current value

    // Return unsubscribe function
    return () => {
      this.subscribers.delete(callback)
    }
  }

  set(newValue) {
    this.value = newValue
    this.subscribers.forEach((callback) => callback(newValue))
  }

  update(fn) {
    this.set(fn(this.value))
  }
}

class ReadableStore {
  constructor(value, start) {
    this.value = value
    this.subscribers = new Set()
    this.start = start
    this.stop = null
  }

  subscribe(callback) {
    this.subscribers.add(callback)

    if (this.subscribers.size === 1 && this.start) {
      this.stop = this.start((value) => {
        this.value = value
        this.subscribers.forEach((cb) => cb(value))
      })
    }

    callback(this.value) // Call immediately with current value

    // Return unsubscribe function
    return () => {
      this.subscribers.delete(callback)
      if (this.subscribers.size === 0 && this.stop) {
        this.stop()
        this.stop = null
      }
    }
  }
}

// Factory functions
export function writable(value) {
  return new WritableStore(value)
}

export function readable(value, start) {
  return new ReadableStore(value, start)
}

export function derived(stores, fn) {
  const storeArray = Array.isArray(stores) ? stores : [stores]
  let currentValues = storeArray.map((store) => store.value)

  return readable(fn(...currentValues), (set) => {
    const unsubscribers = storeArray.map((store, index) =>
      store.subscribe((value) => {
        currentValues[index] = value
        set(fn(...currentValues))
      }),
    )

    return () => {
      unsubscribers.forEach((unsub) => unsub())
    }
  })
}

export function get(store) {
  return store.value
}

// Default export for compatibility
export default {
  writable,
  readable,
  derived,
  get,
}

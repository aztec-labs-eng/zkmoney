// React Native logging implementation
declare var __DEV__: boolean | undefined

interface LoggerConfig {
  severity: "debug" | "info" | "warn" | "error"
  transport?: any
  transportOptions?: {
    colors?: {
      info?: string
      warn?: string
      error?: string
    }
  }
  async?: boolean
  dateFormat?: string
  printLevel?: boolean
  printDate?: boolean
  enabled?: boolean
}

interface Logger {
  debug: (msg: string) => void
  info: (msg: string) => void
  warn: (msg: string) => void
  error: (msg: string) => void
}

// Simple React Native compatible logger
class ReactNativeLogger implements Logger {
  private enabled: boolean
  private isDev: boolean

  constructor(config: LoggerConfig) {
    this.enabled = config.enabled ?? true
    this.isDev = (typeof __DEV__ !== "undefined" ? __DEV__ : true) ?? true
  }

  private formatMessage(level: string, name: string, msg: string): string {
    const timestamp = new Date().toISOString()
    return `[${timestamp}] [${level.toUpperCase()}] [${name}] ${msg}`
  }

  debug(msg: string) {
    if (this.enabled && this.isDev) {
      console.log(msg)
    }
  }

  info(msg: string) {
    if (this.enabled) {
      console.info(msg)
    }
  }

  warn(msg: string) {
    if (this.enabled) {
      console.warn(msg)
    }
  }

  error(msg: string) {
    if (this.enabled) {
      console.error(msg)
    }
  }
}

const defaultConfig: LoggerConfig = {
  severity: typeof __DEV__ !== "undefined" && __DEV__ ? "debug" : "error",
  async: true,
  dateFormat: "time",
  printLevel: true,
  printDate: true,
  enabled: true,
}

const log = new ReactNativeLogger(defaultConfig)

export function createDebugLogger(name: string) {
  return (msg: string) => {
    const formatted = `[${name}] ${msg}`
    log.debug(formatted)
  }
}

export function createLogger(name: string) {
  return {
    debug: (msg: string) => {
      const formatted = `[${name}] ${msg}`
      log.debug(formatted)
    },
    info: (msg: string) => {
      const formatted = `[${name}] ${msg}`
      log.info(formatted)
    },
    warn: (msg: string) => {
      const formatted = `[${name}] ${msg}`
      log.warn(formatted)
    },
    error: (msg: string) => {
      const formatted = `[${name}] ${msg}`
      log.error(formatted)
    },
  }
}

export function initLogger() {
  // React Native logs are initialized by default
  // This function exists for compatibility with the existing API
}

export default log

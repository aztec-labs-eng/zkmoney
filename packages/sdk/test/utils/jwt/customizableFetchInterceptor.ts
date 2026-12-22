const originalFetch = global.fetch

const defaultMockResponse = {
  success: true,
  message: "This is a mock response",
  data: {
    id: 1,
    name: "Mock Data",
    timestamp: new Date().toISOString(),
  },
}

interface InterceptorConfig {
  mockResponse?: unknown
  statusCode?: number
  headers?: Record<string, string>
  logRequests?: boolean
  logMessage?: string
  shouldIntercept?: (url: string, options?: RequestInit) => boolean
}

let currentConfig: InterceptorConfig = {
  mockResponse: defaultMockResponse,
  statusCode: 200,
  headers: { "Content-Type": "application/json" },
  logRequests: true,
  logMessage: "hello!",
  shouldIntercept: () => true,
}

export function setupFetchInterceptor(config: InterceptorConfig = {}) {
  currentConfig = { ...currentConfig, ...config }

  global.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input.toString()

    if (currentConfig.shouldIntercept && !currentConfig.shouldIntercept(url, init)) {
      return originalFetch(input, init)
    }

    if (currentConfig.logMessage) {
      console.log(currentConfig.logMessage)
    }

    if (currentConfig.logRequests) {
      console.log(`Intercepted fetch request to: ${url}`)
      if (init) {
        console.log(`Method: ${init.method || "GET"}`)
        if (init.body) {
          console.log(`Body: ${init.body.toString()}`)
        }
      }
    }

    let responseData = currentConfig.mockResponse
    if (typeof responseData === "function") {
      responseData = responseData(url, init)
    }

    const responseBody =
      typeof responseData === "object" ? JSON.stringify(responseData) : String(responseData)

    return new Response(responseBody, {
      status: currentConfig.statusCode || 200,
      headers: currentConfig.headers || { "Content-Type": "application/json" },
    })
  }

  return { restoreFetch }
}

export function updateInterceptorConfig(config: InterceptorConfig) {
  currentConfig = { ...currentConfig, ...config }
}

export function restoreFetch() {
  global.fetch = originalFetch
}

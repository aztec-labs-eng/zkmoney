import * as Sentry from "@sentry/react"
import * as ReactDOM from "react-dom/client"
import App from "./App"

Sentry.init({
  dsn: "https://76dcfd98ff50f46df6a673e19600be6e@o4509270048243712.ingest.de.sentry.io/4509270231613521",
  integrations: [
    Sentry.browserTracingIntegration(),
  ],
  // Preserve privacy as much as we can
  sendDefaultPii: false,
  // Set tracesSampleRate to 1.0 to capture 100%
  // of transactions for performance monitoring.
  tracesSampleRate: 1.0,
  // Set `tracePropagationTargets` to control for which URLs distributed tracing should be enabled
  tracePropagationTargets: ["localhost", /^https?:\/\/app.obsidion\.xyz\//],
})

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement)
root.render(<App />)

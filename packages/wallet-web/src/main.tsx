// import * as Sentry from "@sentry/react"
import * as ReactDOM from "react-dom/client"
import App from "./App"

// Sentry.init({
//   dsn: "https://76dcfd98ff50f46df6a673e19600be6e@o4509270048243712.ingest.de.sentry.io/4509270231613521",
//   // Preserve privacy as much as we can
//   sendDefaultPii: false,
// })
const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement)
root.render(<App />)

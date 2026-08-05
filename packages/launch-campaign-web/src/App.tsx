import { AppProvider, useApp } from "./state/AppContext"
import { Landing } from "./screens/Landing"
import { Verified } from "./screens/Verified"
import { QueueActions } from "./screens/QueueActions"
import { YoureIn } from "./screens/YoureIn"
import { DevStatesPanel } from "./components/DevStatesPanel"
import { devOverrides } from "./mocks"

function Router() {
  const app = useApp()
  switch (app.screen) {
    case "landing":
      return <Landing />
    case "verified":
      return <Verified />
    case "queue":
      return <QueueActions />
    case "in":
      return <YoureIn />
  }
}

export function App() {
  return (
    <AppProvider>
      <Router />
      {devOverrides.devPanel && <DevStatesPanel />}
    </AppProvider>
  )
}

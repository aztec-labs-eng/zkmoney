import { AuroraBackground, TabBarShell, ZkMoneyRoot } from "@obsidion/web-ds"
import { Outlet, useLocation, useNavigate } from "react-router-dom"

const TABS = [
  { name: "home", label: "Home", icon: "home" },
  { name: "activity", label: "Activity", icon: "history-clock" },
]

/** The app frame: dark canvas, a phone-width column centered on desktop, aurora background. */
export function AppShell() {
  return (
    <ZkMoneyRoot flush style={{ minHeight: "100dvh", display: "flex", justifyContent: "center" }}>
      <div
        style={{
          position: "relative",
          width: "min(430px, 100vw)",
          minHeight: "100dvh",
          overflow: "hidden",
        }}
      >
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div
          style={{
            position: "relative",
            minHeight: "100dvh",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div style={{ flex: 1, display: "flex", flexDirection: "column", padding: "0 16px" }}>
            <Outlet />
          </div>
        </div>
      </div>
    </ZkMoneyRoot>
  )
}

/** Home/Activity wrapper with the bottom tab bar pinned. */
export function TabLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const activeTab = location.pathname === "/activity" ? "activity" : "home"

  return (
    <>
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <Outlet />
      </div>
      <div style={{ position: "sticky", bottom: 0 }}>
        <TabBarShell
          tabs={TABS}
          activeTab={activeTab}
          onTabChange={(name) => navigate(name === "activity" ? "/activity" : "/")}
        />
      </div>
    </>
  )
}

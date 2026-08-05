import { IconCircle, SideNav } from "@obsidion/web-ds"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { AppHeader } from "./AppHeader"
import { useMediaQuery } from "./useMediaQuery"
import "./shell.css"

const TABS = [
  { key: "overview", label: "Overview", icon: "home" },
  { key: "deposits", label: "Deposits", icon: "tray-deposit" },
  { key: "withdrawals", label: "Withdrawals", icon: "tray-withdraw" },
  { key: "balances", label: "Balances", icon: "wallet" },
  { key: "paylinks", label: "Paylinks", icon: "link" },
  { key: "accounts", label: "Accounts", icon: "person-circle" },
  { key: "settings", label: "Settings", icon: "gear" },
]

export function ShellLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const collapsed = useMediaQuery("(max-width: 900px)")
  const activeKey = location.pathname.split("/")[1] ?? ""

  return (
    <div className="rk-shell">
      <SideNav
        collapsed={collapsed}
        brand={
          <>
            <IconCircle name="lock-shield" size={34} glyphSize={16} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span className="zkm-type-card-title">Recovery Kit</span>
              <span className="zkm-type-caption">zk.money</span>
            </div>
          </>
        }
        items={TABS}
        activeKey={activeKey}
        onSelect={(key) => navigate(`/${key}`)}
      />
      <main className="rk-main">
        <AppHeader />
        <div className="rk-content">
          <Outlet />
        </div>
      </main>
    </div>
  )
}

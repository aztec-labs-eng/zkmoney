import { useEffect, useState } from "react"
import { Callout, Card, DataTable, GradientText, Shimmer, StatusPill } from "@obsidion/web-ds"
import type { L2Account } from "../../domain"
import { shortAddress } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { usePrefs } from "../../state/PrefsProvider"

/** Every L2 address the connected master secret derives, per rollup and account contract version. */
export function AccountsScreen() {
  const { accounts } = useServices()
  const { expertMode } = usePrefs()
  const [items, setItems] = useState<L2Account[] | null>(null)

  useEffect(() => {
    let alive = true
    void accounts.list().then((list) => alive && setItems(list))
    return () => {
      alive = false
    }
  }, [accounts])

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="rk-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <GradientText gradient="title" size={26}>
            Accounts
          </GradientText>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            Every address your master secret derives
          </span>
        </div>
      </div>
      <Callout tone="info" title="One secret, many addresses">
        Each address is derived from your master secret and the account contract's class ID on that
        rollup. A new account contract version means a new class ID, and therefore a new address,
        even on the same rollup version. The same contract also compiles to a different class ID on
        each rollup, so addresses never carry over between versions.
      </Callout>
      {items === null ? (
        <Shimmer>
          <Card padding={24} style={{ height: 160 }}>
            <span className="zkm-type-body">Deriving addresses…</span>
          </Card>
        </Shimmer>
      ) : (
        <DataTable
          columns={[
            {
              key: "address",
              header: "Address",
              width: expertMode ? "1fr" : "150px",
              render: (a: L2Account) => (
                <span className="rk-mono" style={{ color: "var(--text-primary)" }}>
                  {expertMode ? a.address : shortAddress(a.address)}
                </span>
              ),
            },
            {
              key: "rollup",
              header: "Rollup",
              width: "80px",
              render: (a: L2Account) => a.rollupVersion,
            },
            {
              key: "contract",
              header: "Account version",
              width: "210px",
              render: (a: L2Account) => a.contractVersion,
            },
            {
              key: "classId",
              header: "Class ID",
              width: expertMode ? "1fr" : "140px",
              render: (a: L2Account) => (
                <span className="rk-mono" title={a.classId}>
                  {expertMode ? a.classId : shortAddress(a.classId)}
                </span>
              ),
            },
            {
              key: "status",
              header: "Status",
              width: "160px",
              render: (a: L2Account) =>
                a.status === "active" ? (
                  <StatusPill
                    label="Active"
                    icon="check-circle"
                    iconColor="var(--accent-green)"
                    labelColor="var(--accent-green)"
                  />
                ) : (
                  <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                    Nothing on this version
                  </span>
                ),
            },
          ]}
          rows={items}
          rowKey={(a) => a.id}
        />
      )}
    </div>
  )
}

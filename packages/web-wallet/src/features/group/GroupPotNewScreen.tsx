import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { sanitizePotName } from "@obsidion/front-core"
import { decodePotPubkey } from "@obsidion/sdk"
import { showReportableError } from "../../errors/errorModal"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { useBack } from "../../ui/hooks"
import { ownPotSigningPubkey } from "../contacts/requestActions"
import { rememberLink } from "../paylink/linkRecords"
import { NewPotForm } from "../paylink/NewPotForm"
import { createSplitLink, type PotSettings } from "../paylink/splitLink"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { plural } from "./balanceRows"
import { announceGroupPot } from "./groupActions"
import { groupRoute } from "./groupManifest"
import { GroupShell } from "./GroupScreen"
import { useGroup } from "./useGroup"

/**
 * Start a pot inside a group. The roster is the group's, as it stands now, so nobody is invited:
 * every member already holds a pot key the group knows. The link then goes to the group.
 */
export function GroupPotNewScreen() {
  const navigate = useNavigate()
  const { group, groupId, myTag, decimals, label } = useGroup()
  const back = useBack(groupRoute(groupId))
  const deps = usePaylinkDeps()
  const [busy, setBusy] = useState(false)

  if (!group) {
    return (
      <GroupShell title="New pot" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't on this device.
        </span>
      </GroupShell>
    )
  }

  const others = group.members.filter((m) => m.tag !== myTag)
  const waiting = others.filter((m) => !m.signerPubkey || !m.address)

  const start = async (name: string | undefined, settings: PotSettings) => {
    if (!deps) return
    setBusy(true)
    try {
      const potName = sanitizePotName(name)
      const members = [
        deps.account.getAddress(),
        ...others.map((m) => AztecAddress.fromStringUnsafe(m.address!)),
      ]
      const link = await createSplitLink(
        deps,
        {
          members,
          signerPubkeys: [
            decodePotPubkey(await ownPotSigningPubkey()),
            ...others.map((m) => decodePotPubkey(m.signerPubkey!)),
          ],
          memberTags: [myTag, ...others.map((m) => m.tag)],
          name: potName,
        },
        { ...settings, threshold: Math.min(settings.threshold, members.length), groupId },
      )
      rememberLink(accountLocalStorage, {
        fragment: link.fragment,
        flavor: "split",
        role: "created",
        detail: plural(members.length, "member"),
        name: potName,
      })
      await announceGroupPot(group, myTag, {
        potFragment: link.fragment,
        ...(potName ? { name: potName } : {}),
      })
      navigate(`/pots/pot#${link.fragment}`, { replace: true })
    } catch (e) {
      showReportableError(e, "paylink:pot-create")
    } finally {
      setBusy(false)
    }
  }

  return (
    <GroupShell title="New pot" onBack={back}>
      <NewPotForm
        groupName={group.name ?? "the group"}
        memberCount={group.members.length}
        decimals={decimals}
        busy={busy}
        disabled={!deps || waiting.length > 0}
        onSubmit={(name, settings) => void start(name, settings)}
      >
        <div>
          <div className="ww-pot-label">
            <span className="zkm-field__label">Members</span>
            <span className="ww-pot-label__count">{group.members.length}</span>
          </div>
          <div className="ww-pay__summary">
            {group.members.map((m) => (
              <div key={m.tag} className="ww-pot-row">
                <span className="ww-pot-row__who">{m.tag === myTag ? "You" : label(m.tag)}</span>
                {waiting.includes(m) && <span className="ww-pot-row__status">Not joined</span>}
              </div>
            ))}
          </div>
          {waiting.length > 0 && (
            <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
              Waiting on {plural(waiting.length, "member")} to join the group.
            </span>
          )}
        </div>
      </NewPotForm>
    </GroupShell>
  )
}

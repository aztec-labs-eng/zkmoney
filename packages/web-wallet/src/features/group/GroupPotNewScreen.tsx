import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { sanitizePotName } from "@obsidion/front-core"
import { decodePotPubkey } from "@obsidion/sdk"
import { showReportableError } from "../../errors/errorModal"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { useBack } from "../../ui/hooks"
import { ownPotSigningPubkey } from "../contacts/requestActions"
import { usePublishedPotKeys } from "../contacts/usePublishedPotKeys"
import { rememberLink } from "../paylink/linkRecords"
import { NewPotForm } from "../paylink/NewPotForm"
import { createSplitLink, type PotSettings } from "../paylink/splitLink"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { plural } from "./balanceRows"
import { announceGroupPot } from "./groupActions"
import { groupRoute } from "./groupManifest"
import { groupPotSeats } from "./groupPotSeats"
import { GroupShell } from "./GroupScreen"
import { useGroup } from "./useGroup"

/**
 * Start a pot inside a group. The roster is the group's, as it stands now, so nobody is invited: a
 * member is seated from their join, else from the pot key published beside their name. The link
 * then goes to the group.
 */
export function GroupPotNewScreen() {
  const navigate = useNavigate()
  const { group, groupId, myTag, decimals, label } = useGroup()
  const back = useBack(groupRoute(groupId))
  const deps = usePaylinkDeps()
  const [busy, setBusy] = useState(false)
  const others = group?.members.filter((m) => m.tag !== myTag) ?? []
  const { keys, pending } = usePublishedPotKeys(
    others.filter((m) => !m.signerPubkey || !m.address).map((m) => m.tag),
  )
  const { seats, waiting } = groupPotSeats(others, keys)

  if (!group) {
    return (
      <GroupShell title="New pot" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't on this device.
        </span>
      </GroupShell>
    )
  }

  const start = async (name: string | undefined, settings: PotSettings) => {
    if (!deps) return
    setBusy(true)
    try {
      const potName = sanitizePotName(name)
      const members = [
        deps.account.getAddress(),
        ...seats.map((m) => AztecAddress.fromStringUnsafe(m.address)),
      ]
      const link = await createSplitLink(
        deps,
        {
          members,
          signerPubkeys: [
            decodePotPubkey(await ownPotSigningPubkey()),
            ...seats.map((m) => decodePotPubkey(m.signerPubkey)),
          ],
          memberTags: [myTag, ...seats.map((m) => m.tag)],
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
    <GroupShell title="New pot" onBack={back} className="ww-pot-card--fill">
      <NewPotForm
        groupName={group.name ?? "the group"}
        memberCount={group.members.length}
        who={`All ${group.members.length} members`}
        roster={
          <span className="ww-pot-hint">
            {group.members.map((m) => label(m.tag)).join(", ")}. Fixed once the pot starts.
          </span>
        }
        decimals={decimals}
        busy={busy}
        disabled={!deps || pending || waiting.length > 0}
        onSubmit={(name, settings) => void start(name, settings)}
      >
        {!pending && waiting.length > 0 && (
          <span className="ww-pot-hint" data-tone="pink">
            Waiting on {waiting.map((m) => label(m.tag)).join(", ")} to join the group.
          </span>
        )}
      </NewPotForm>
    </GroupShell>
  )
}

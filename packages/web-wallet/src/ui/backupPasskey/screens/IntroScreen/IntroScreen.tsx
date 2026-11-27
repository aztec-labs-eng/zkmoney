import { FactBox, InfoBox, NextSteps, SheetShell, TopNavIconButton } from "@obsidion/web-ds"
import type { Fact } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { usdFromCents } from "../../../parts/format"
import { addCost, feeSplit } from "@obsidion/wallet-features/backupPasskey/backupCost"
import { reportIntroAnswered } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import type {
  BackupScreenProps,
  IntroCost,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/IntroScreen/IntroScreen.copy"

/** The fee and its breakdown. */
function costFact({ funding, fixed }: IntroCost): Fact {
  const { fee } = addCost(funding)
  // The network part carries Faster's tip.
  const [network, fixedCents] = feeSplit(fee, fixed)
  return {
    label: copy.cost,
    value: fmt(copy.costValue, { amount: usdFromCents(fee) }),
    hint: {
      label: copy.costHint.title,
      title: copy.costHint.title,
      rows: [
        { label: copy.costHint.fixed, value: usdFromCents(fixedCents) },
        { label: copy.costHint.network, value: usdFromCents(network) },
      ],
      note: copy.costHint.note,
      // Below, it would cover the Time row and the first step.
      above: true,
    },
  }
}

/** A figure still being read shimmers, as a fee being quoted does. */
const reading = (figure: string) => (
  <span className="ww-available" aria-busy>
    {figure}
  </span>
)

/** A2: what the add costs and takes, before the first passkey prompt. */
export function IntroScreen({ screen, actions }: BackupScreenProps<"intro">) {
  const { cost, eta, picker, links, busy } = screen
  const { telemetry } = useSession().page.platform
  const minutes = eta === undefined ? undefined : Math.ceil(eta / 60)
  const facts: Fact[] = [
    cost
      ? costFact(cost)
      : { label: copy.cost, value: reading(fmt(copy.costValue, { amount: usdFromCents(0n) })) },
    {
      label: copy.time,
      value:
        minutes === undefined
          ? reading(fmt(copy.timeValue, { minutes: "-" }))
          : fmt(copy.timeValue, { minutes }),
    },
  ]
  return (
    <>
      {/* The card's own back slot, beside its close button. */}
      <div className="ww-modal__back">
        <TopNavIconButton
          icon="chevron-left"
          ariaLabel={copy.back}
          onClick={() => {
            reportIntroAnswered(telemetry, "back", screen)
            actions.start()
          }}
          disabled={busy}
          testId="backup-back"
        />
      </div>
      <SheetShell
        hero="key"
        title={copy.title}
        lead={copy.lead}
        primary={{
          label: picker ? copy.choose : copy.continue,
          onClick: () => {
            reportIntroAnswered(telemetry, "continue", screen)
            if (picker) actions.start("place")
            else actions.add()
          },
          loading: busy,
          testId: "backup-continue",
        }}
      >
        <FactBox facts={facts} />
        {/* Above the steps, so it shows without scrolling. */}
        {links > 0 && (
          <InfoBox title={links === 1 ? copy.links.one : fmt(copy.links.many, { count: links })}>
            {links === 1 ? copy.links.oneDetail : copy.links.manyDetail}
          </InfoBox>
        )}
        <NextSteps
          title={copy.next}
          steps={[
            { label: copy.steps.save },
            { label: copy.steps.approve },
            { label: copy.steps.move },
            {
              label: minutes === undefined ? copy.steps.done : fmt(copy.steps.doneIn, { minutes }),
            },
          ]}
        />
      </SheetShell>
    </>
  )
}

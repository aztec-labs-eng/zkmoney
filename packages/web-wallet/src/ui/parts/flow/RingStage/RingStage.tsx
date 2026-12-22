import { useState, type ReactNode } from "react"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { RingLoader, type RingPhase } from "../RingLoader/RingLoader"
import { StageNote, type StageNoteTone } from "../StageNote/StageNote"
import { shownRing } from "./ringHandOff"
import styles from "./RingStage.module.css"

export { RING_TOKEN_SIZE, type RingPhase } from "../RingLoader/RingLoader"

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

export const ringStageSheet = styles.sheet

export interface RingStageBlock {
  key: string
  chip?: { text: ReactNode; tone: "live" | "done" }
  title: ReactNode
  line: ReactNode
  note?: ReactNode
  noteLines?: readonly string[]
  noteTone?: StageNoteTone
  button?: { label: string; onClick: () => void }
}

export function RingStage({
  active,
  ring,
  front,
  back,
  landing,
  credited,
  blocks,
  testId,
}: {
  active: string
  ring: RingPhase
  front: ReactNode
  back: ReactNode
  landing: ReactNode
  credited?: ReactNode
  blocks: readonly RingStageBlock[]
  testId?: string
}) {
  const [landed, setLanded] = useState(ring)
  const ringShown = reducedMotion() ? ring : shownRing(landed, ring)
  const shownBlock = ring === "arrived" && ringShown !== "arrived" ? null : active

  return (
    <div className={styles.stage} data-testid={testId}>
      <RingLoader
        phase={ringShown}
        next={ringShown === ring ? undefined : ring}
        onLanded={setLanded}
        front={front}
        back={back}
        landing={ringShown === "arrived" && credited ? credited : landing}
      />
      <div className={styles.blocks}>
        {blocks.map((block) => {
          const shown = block.key === shownBlock
          return (
            <div
              key={block.key}
              className={styles.block}
              data-active={shown || undefined}
              data-arrived={(shown && ring === "arrived") || undefined}
              aria-hidden={!shown || undefined}
              inert={!shown}
            >
              {block.chip && (
                <p className={styles.chip} data-tone={block.chip.tone}>
                  {block.chip.text}
                </p>
              )}
              <div className={styles.text}>
                <GradientText size={24} weight={700}>
                  {block.title}
                </GradientText>
                <div className={styles.lines}>
                  <p className={styles.line}>{block.line}</p>
                </div>
              </div>
              {(block.note || block.noteLines) && (
                <StageNote tone={block.noteTone} className={styles.note}>
                  {block.noteLines ? (
                    <span className={styles.noteLines}>
                      {block.noteLines.map((line) => (
                        <span key={line}>{line}</span>
                      ))}
                    </span>
                  ) : (
                    <span>{block.note}</span>
                  )}
                </StageNote>
              )}
              {block.button && (
                <PrimaryGradientButton
                  className={styles.button}
                  title={block.button.label}
                  onClick={block.button.onClick}
                />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

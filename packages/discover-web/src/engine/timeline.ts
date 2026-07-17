import { clamp01 } from "./math"

/** A chapter occupies `length` viewport-heights of document. The pinned stage plays
 * its choreography over the first (length - 1) viewport-heights of scrolling; the
 * final viewport-height is the handoff into the next chapter's pin. */
export interface ChapterSpec {
  id: string
  length: number
}

export interface TimelinePosition {
  /** Index of the chapter whose section contains the scroll position. */
  index: number
  /** 0..1 progress through that chapter's choreography. */
  local: number
  /** Continuous position across the whole journey: index + local. */
  global: number
}

/** Section start offsets (in viewport-heights) for each chapter. */
export function chapterStarts(chapters: readonly ChapterSpec[]): number[] {
  const starts: number[] = []
  let acc = 0
  for (const c of chapters) {
    starts.push(acc)
    acc += c.length
  }
  return starts
}

export function totalLength(chapters: readonly ChapterSpec[]): number {
  return chapters.reduce((acc, c) => acc + c.length, 0)
}

/** Map a scroll offset (in viewport-heights) to a chapter + local progress.
 * Deterministic and monotonic: the same `y` always yields the same position,
 * so reversing scroll replays the identical states in reverse. */
export function positionAt(chapters: readonly ChapterSpec[], y: number): TimelinePosition {
  const starts = chapterStarts(chapters)
  const total = totalLength(chapters)
  const yc = Math.max(0, Math.min(y, total))
  let index = 0
  for (let i = chapters.length - 1; i >= 0; i--) {
    if (yc >= starts[i]) {
      index = i
      break
    }
  }
  const playable = Math.max(chapters[index].length - 1, 0.0001)
  const local = clamp01((yc - starts[index]) / playable)
  return { index, local, global: index + local }
}

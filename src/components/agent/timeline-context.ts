import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'

export interface TimelineContextValue {
  /** The scrolling timeline element (expand/collapse keeps the clicked row in place) */
  scrollRef: React.RefObject<HTMLDivElement | null>
  /** Gallery image ids the model still receives as pictures */
  liveImages: Set<number>
  expandReasoning: boolean
  /** Mobile: row details open in a bottom sheet */
  openSheet: ((s: { header: ReactNode; body: ReactNode }) => void) | null
  /** Stop following new content (a row the user toggles keeps its place) */
  unstick: () => void
}

export const TimelineContext = createContext<TimelineContextValue>({
  scrollRef: { current: null },
  liveImages: new Set(),
  expandReasoning: false,
  openSheet: null,
  unstick: () => {},
})

export function useTimeline() {
  return useContext(TimelineContext)
}

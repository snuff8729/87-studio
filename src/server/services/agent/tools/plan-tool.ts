/**
 * `propose_plan` (spec §5.4): a human-readable list of intended changes. The
 * runner handles it specially — the call becomes an `awaiting` plan card; it
 * is never "run". Exposed only in plan mode.
 */
import { ToolError } from './types'
import type { AgentTool } from './types'
import type { PlanKind, PlanStep } from '@/lib/agent/types'
import { PLAN_KINDS } from '@/lib/agent/types'

export const PROPOSE_PLAN = 'propose_plan'

const MAX_STEPS = 50

export const PROPOSE_PLAN_TOOL: AgentTool = {
  name: PROPOSE_PLAN,
  grade: 'read',
  description:
    'Plan mode only: propose the changes you intend to make, as a list the user approves or rejects. Write tools are available only after the user approves, and only for the kinds listed in the plan. Use names the user recognizes in `target` (project, scene, character, item names).',
  parameters: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description: 'Short markdown explanation of the plan (why and what).',
      },
      steps: {
        type: 'array',
        description: 'The intended changes, in order.',
        items: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: [...PLAN_KINDS],
              description: 'What kind of data the step changes.',
            },
            target: {
              type: 'string',
              description: 'What is changed, e.g. `Outfit item "Blazer"`.',
            },
            description: {
              type: 'string',
              description: 'What will change, in one sentence.',
            },
          },
          required: ['kind', 'target', 'description'],
        },
      },
    },
    required: ['summary', 'steps'],
  },
  run: () =>
    Promise.reject(new ToolError('propose_plan is handled by the runner')),
}

/** Validates `propose_plan` arguments (throws ToolError with the reason). */
export function parsePlanArgs(args: unknown): {
  summary: string
  steps: Array<PlanStep>
} {
  const o = (args && typeof args === 'object' ? args : {}) as Record<
    string,
    unknown
  >
  const summary = typeof o.summary === 'string' ? o.summary.trim() : ''
  if (!summary) throw new ToolError('`summary` is required.')
  if (!Array.isArray(o.steps) || o.steps.length === 0) {
    throw new ToolError('`steps` must list at least one change.')
  }
  if (o.steps.length > MAX_STEPS) {
    throw new ToolError(`At most ${MAX_STEPS} steps.`)
  }
  const steps = o.steps.map((s, i): PlanStep => {
    const st = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>
    const kind = st.kind
    if (!(PLAN_KINDS as ReadonlyArray<unknown>).includes(kind)) {
      throw new ToolError(
        `steps[${i}].kind must be one of: ${PLAN_KINDS.join(', ')}.`,
      )
    }
    return {
      kind: kind as PlanKind,
      target: typeof st.target === 'string' ? st.target.trim() : '',
      description:
        typeof st.description === 'string' ? st.description.trim() : '',
    }
  })
  return { summary, steps }
}

/** Tool result after approval. */
export function planApprovedText(kinds: Array<PlanKind>): string {
  return `Plan approved. Carry it out now using the write tools. Allowed kinds: ${kinds.join(', ')}.`
}

/** Distinct kinds of a plan, in first-appearance order. */
export function planKinds(steps: Array<PlanStep>): Array<PlanKind> {
  return [...new Set(steps.map((s) => s.kind))]
}

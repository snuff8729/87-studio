/**
 * Write tools (phase 2). Tasks 6–8 add theirs to this list (project / scene
 * / reserve, bundle / style / gallery / Quick, character parts). Undo
 * adapters register themselves in `../undo/registry.ts`.
 */
import { PROJECT_WRITE_TOOLS } from './write-project'
import { SCENE_WRITE_TOOLS } from './write-scenes'
import type { WriteTool } from './write-types'

export const WRITE_TOOLS: Array<WriteTool> = [
  ...PROJECT_WRITE_TOOLS,
  ...SCENE_WRITE_TOOLS,
]

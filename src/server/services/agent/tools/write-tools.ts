/**
 * Write tools (phase 2). Tasks 6–8 add theirs to this list (project / scene
 * / reserve, bundle / style / gallery / Quick, character parts). Undo
 * adapters register themselves in `../undo/registry.ts`.
 */
import { CHARACTER_PARTS_WRITE_TOOLS } from './write-character-parts'
import { GALLERY_WRITE_TOOLS } from './write-gallery'
import { LIBRARY_TEXT_WRITE_TOOLS } from './write-library-text'
import { MISC_WRITE_TOOLS } from './write-misc'
import { PARTS_WRITE_TOOLS } from './write-parts'
import { PARTS_MORE_WRITE_TOOLS } from './write-parts-more'
import { PROJECT_WRITE_TOOLS } from './write-project'
import { QUICK_WRITE_TOOLS } from './write-quick'
import { SCENE_WRITE_TOOLS } from './write-scenes'
import type { WriteTool } from './write-types'

export const WRITE_TOOLS: Array<WriteTool> = [
  ...PROJECT_WRITE_TOOLS,
  ...SCENE_WRITE_TOOLS,
  ...LIBRARY_TEXT_WRITE_TOOLS,
  ...GALLERY_WRITE_TOOLS,
  ...QUICK_WRITE_TOOLS,
  ...PARTS_WRITE_TOOLS,
  ...PARTS_MORE_WRITE_TOOLS,
  ...CHARACTER_PARTS_WRITE_TOOLS,
  ...MISC_WRITE_TOOLS,
]

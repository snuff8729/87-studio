import { useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Cancel01Icon,
  Delete02Icon,
  Download04Icon,
  FileExportIcon,
  Layers01Icon,
  MoreVerticalIcon,
  PaintBrush02Icon,
  PuzzleIcon,
  RotateLeft01Icon,
  UserMultiple02Icon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import { BulkCharactersDialog } from './bulk-characters-dialog'
import { BulkPositionsDialog } from './bulk-positions-dialog'
import { ReserveStepper } from './scene-card'
import { MoveToPackSub } from './project-pack-provider'
import { selectAllState } from './scene-selection'
import type { LoraEntry } from '@/lib/loras'
import type { BulkLorasChange } from '@/components/loras/bulk-loras-dialog'
import type { ReactNode } from 'react'
import type { BulkPositionCharacter } from './bulk-positions-dialog'
import type {
  BulkCastChange,
  BulkCastCharacter,
} from './bulk-characters-dialog'
import type { ScenePositionSpec } from '@/lib/character-positions'
import type { StyleChoice } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import { BulkLorasDialog } from '@/components/loras/bulk-loras-dialog'
import { BulkStyleDialog } from '@/components/styles/bulk-style-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DeleteFilesOption } from '@/components/workspace/delete-files-option'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const ICON_BUTTON =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-primary/15 hover:text-foreground disabled:pointer-events-none disabled:opacity-40'

/**
 * Header shown while scenes are being selected (rail, board and selection
 * grid). One line: exit, select-all, "{n} selected", then icon actions that
 * are disabled while nothing is checked.
 */
export function SceneSelectionHeader({
  count,
  total,
  onExit,
  onToggleAll,
  onApplyCount,
  onResetCount,
  onSaveTemplate,
  onSetAxes,
  onMoveToPack,
  onDelete,
  deleteImageCount,
  renderExport,
  positions,
  cast,
  loras,
  style,
  end,
  className,
}: {
  /** Checked (visible) scenes */
  count: number
  /** Visible scenes */
  total: number
  onExit: () => void
  /** Checks every visible scene, or clears when all are checked */
  onToggleAll: () => void
  onApplyCount: (count: number) => void
  onResetCount: () => void
  onSaveTemplate: () => void
  /** Opens the view/framing dialog for the checked scenes */
  onSetAxes?: () => void
  /** Moves the checked scenes to the end of a pack */
  onMoveToPack: (packId: number) => void
  onDelete: (deleteFiles: boolean) => Promise<void> | void
  /** Images of the checked scenes (shown in the delete dialog) */
  deleteImageCount: number
  /** Wraps the export trigger in the export dialog (omitted = no export) */
  renderExport?: (trigger: ReactNode) => ReactNode
  /** Bulk character positions (omitted = no action, e.g. V3 or no characters) */
  positions?: {
    characters: Array<BulkPositionCharacter>
    aspect: number
    onApply: (characterId: number, position: ScenePositionSpec) => Promise<void>
  }
  /** Bulk scene cast (omitted = no action, e.g. no characters) */
  cast?: {
    characters: Array<BulkCastCharacter>
    onApply: (changes: Array<BulkCastChange>) => Promise<void>
  }
  /** Bulk scene LoRAs (omitted = no action) */
  loras?: {
    projectLoras: Array<LoraEntry>
    sceneLoraNames: Array<string>
    onApply: (change: BulkLorasChange) => Promise<void>
  }
  /** Bulk scene style (omitted = no action) */
  style?: {
    projectStyle: StyleChoice
    /** Project engine: only its styles are offered */
    engine: StyleEngine
    /** null = follow the project */
    onApply: (style: StyleChoice | null) => Promise<void>
  }
  /** Trailing slot (e.g. the card size slider) */
  end?: ReactNode
  className?: string
}) {
  const { t } = useTranslation()
  const [countOpen, setCountOpen] = useState(false)
  const [bulkCount, setBulkCount] = useState(1)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteFiles, setDeleteFiles] = useState(false)
  const [positionsOpen, setPositionsOpen] = useState(false)
  const [castOpen, setCastOpen] = useState(false)
  const [lorasOpen, setLorasOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState(false)
  const empty = count === 0
  const state = selectAllState(count, total)

  const exportTrigger = (
    <button
      type="button"
      className={ICON_BUTTON}
      title={t('export.export')}
      aria-label={t('export.export')}
      disabled={empty}
    >
      <HugeiconsIcon icon={Download04Icon} className="size-4" />
    </button>
  )

  return (
    <div
      data-selection-header
      className={cn(
        'flex h-10 shrink-0 items-center gap-0.5 border-b bg-primary/10 px-1.5',
        className,
      )}
    >
      <button
        type="button"
        onClick={onExit}
        className={ICON_BUTTON}
        title={t('scene.exitSelectMode')}
        aria-label={t('scene.exitSelectMode')}
      >
        <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
      </button>
      <Checkbox
        checked={
          state === 'all' ? true : state === 'some' ? 'indeterminate' : false
        }
        onCheckedChange={onToggleAll}
        disabled={total === 0}
        aria-label={t('scene.selectAllToggle')}
        title={state === 'all' ? t('scene.deselectAll') : t('scene.selectAll')}
        className="mx-1"
      />
      <span className="min-w-0 flex-1 truncate text-xs font-medium whitespace-nowrap">
        {t('scene.selectedCount', { count })}
      </span>

      <Popover open={countOpen} onOpenChange={setCountOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={ICON_BUTTON}
            title={t('scene.setCountTitle')}
            aria-label={t('scene.setCountTitle')}
            disabled={empty}
          >
            <HugeiconsIcon icon={Layers01Icon} className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-auto gap-2 p-2"
          data-block-shortcuts
        >
          <div className="text-xs text-muted-foreground">
            {t('scene.setCountTitle')}
          </div>
          <div className="flex items-center gap-2">
            <ReserveStepper
              value={bulkCount}
              onChange={setBulkCount}
              size="xs"
            />
            <Button
              size="xs"
              onClick={() => {
                onApplyCount(bulkCount)
                setCountOpen(false)
              }}
            >
              {t('scene.setCountApply')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      {renderExport && !empty ? renderExport(exportTrigger) : exportTrigger}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={ICON_BUTTON}
            title={t('scene.selectionActions')}
            aria-label={t('scene.selectionActions')}
            disabled={empty}
          >
            <HugeiconsIcon icon={MoreVerticalIcon} className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          <DropdownMenuItem onSelect={() => setTimeout(onSaveTemplate, 0)}>
            <HugeiconsIcon icon={FileExportIcon} />
            {t('scene.convertToTemplate')}
          </DropdownMenuItem>
          {onSetAxes && (
            <DropdownMenuItem onSelect={() => setTimeout(onSetAxes, 0)}>
              <HugeiconsIcon icon={ViewIcon} />
              {t('sceneParts.setAxesMenu')}
            </DropdownMenuItem>
          )}
          <MoveToPackSub onPick={onMoveToPack} />
          {positions && positions.characters.length > 0 && (
            <DropdownMenuItem
              data-bulk-positions-item
              onSelect={() => setTimeout(() => setPositionsOpen(true), 0)}
            >
              <HugeiconsIcon icon={UserMultiple02Icon} />
              {t('positions.bulkAction')}
            </DropdownMenuItem>
          )}
          {cast && cast.characters.length > 0 && (
            <DropdownMenuItem
              data-bulk-cast-item
              onSelect={() => setTimeout(() => setCastOpen(true), 0)}
            >
              <HugeiconsIcon icon={UserMultiple02Icon} />
              {t('sceneCast.bulkAction')}
            </DropdownMenuItem>
          )}
          {loras && (
            <DropdownMenuItem
              data-bulk-loras-item
              onSelect={() => setTimeout(() => setLorasOpen(true), 0)}
            >
              <HugeiconsIcon icon={PuzzleIcon} />
              {t('loras.bulk.menu')}
            </DropdownMenuItem>
          )}
          {style && (
            <DropdownMenuItem
              data-bulk-style-item
              onSelect={() => setTimeout(() => setStyleOpen(true), 0)}
            >
              <HugeiconsIcon icon={PaintBrush02Icon} />
              {t('styleChoice.bulk.menu')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onResetCount}>
            <HugeiconsIcon icon={RotateLeft01Icon} />
            {t('scene.resetCount')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() =>
              setTimeout(() => {
                setDeleteFiles(false)
                setDeleteOpen(true)
              }, 0)
            }
          >
            <HugeiconsIcon icon={Delete02Icon} />
            {t('common.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {end}

      {cast && (
        <BulkCharactersDialog
          open={castOpen}
          onOpenChange={setCastOpen}
          count={count}
          characters={cast.characters}
          onApply={cast.onApply}
        />
      )}

      {loras && (
        <BulkLorasDialog
          open={lorasOpen}
          onOpenChange={setLorasOpen}
          count={count}
          projectLoras={loras.projectLoras}
          sceneLoraNames={loras.sceneLoraNames}
          onApply={loras.onApply}
        />
      )}

      {style && (
        <BulkStyleDialog
          open={styleOpen}
          onOpenChange={setStyleOpen}
          count={count}
          projectStyle={style.projectStyle}
          engine={style.engine}
          onApply={style.onApply}
        />
      )}

      {positions && (
        <BulkPositionsDialog
          open={positionsOpen}
          onOpenChange={setPositionsOpen}
          count={count}
          characters={positions.characters}
          aspect={positions.aspect}
          onApply={positions.onApply}
        />
      )}

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('scene.bulkDelete')}
        description={t('scene.bulkDeleteDesc', { count })}
        onConfirm={() => onDelete(deleteFiles)}
      >
        <DeleteFilesOption
          imageCount={deleteImageCount}
          checked={deleteFiles}
          onCheckedChange={setDeleteFiles}
        />
      </ConfirmDialog>
    </div>
  )
}

/** Compact rail (56px): only the exit button and the count. */
export function CompactSelectionHeader({
  count,
  onExit,
}: {
  count: number
  onExit: () => void
}) {
  const { t } = useTranslation()
  return (
    <div
      data-selection-header
      className="flex shrink-0 flex-col items-center gap-1 border-b bg-primary/10 py-1.5"
    >
      <button
        type="button"
        onClick={onExit}
        className={ICON_BUTTON}
        title={t('scene.exitSelectMode')}
        aria-label={t('scene.exitSelectMode')}
      >
        <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
      </button>
      <span
        className="min-w-5 rounded-full bg-primary px-1.5 text-center text-[10px] leading-4 font-medium text-primary-foreground tabular-nums"
        title={t('scene.selectedCount', { count })}
      >
        {count}
      </span>
    </div>
  )
}

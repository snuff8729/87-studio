import { useEffect, useMemo, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowExpand01Icon,
  BookmarkCheck01Icon,
  MoreVerticalIcon,
} from '@hugeicons/core-free-icons'
import { CharacterPositionField } from './character-position-field'
import type { PositionSpec } from '@/lib/character-positions'
import type { SortableId } from '@/components/common/sortable-list/sortable-list'
import { setAgentCharacterFocus } from '@/components/agent/selection-store'
import { PromptEditorHeader } from '@/components/prompt-editor/prompt-editor-header'
import { ExpandedEditorDialog } from '@/components/prompt-editor/expanded-editor-dialog'
import { LazyPromptEditor } from '@/components/quick-generate/lazy-prompt-editor'
import {
  appendTag,
  useTagGallery,
} from '@/components/tag-gallery/use-tag-gallery'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import {
  DragHandle,
  SortableList,
  SortableRow,
} from '@/components/common/sortable-list/sortable-list'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { extractPlaceholders } from '@/lib/placeholder'
import { useBundleNames } from '@/lib/use-bundles'
import { useTranslation } from '@/lib/i18n'

export interface CharacterItem<TId extends string | number> {
  id: TId
  name: string
  prompt: string
  negative: string
  position: PositionSpec
}

export interface CharacterPatch {
  name?: string
  prompt?: string
  negative?: string
  position?: PositionSpec
}

interface CharactersEditorProps<TId extends string | number> {
  characters: Array<CharacterItem<TId>>
  /** Create a character and resolve with its id (it is selected right away) */
  onAdd: () => Promise<TId | undefined> | TId | undefined
  onUpdate: (id: TId, patch: CharacterPatch) => void
  /** Name field lost focus (e.g. restore a blank name) */
  onNameBlur?: (id: TId) => void
  /** Duplicate and resolve with the copy's id */
  onDuplicate: (id: TId) => Promise<TId | undefined> | TId | undefined
  onMove: (id: TId, direction: -1 | 1) => void
  /** Drag-reorder of the chips; gets the full new id order (may be async) */
  onReorder?: (ids: Array<TId>) => void | Promise<unknown>
  onDelete: (id: TId) => void | Promise<void>
  /** Workspace: highlight @{slot:..} names in the prompts and list them */
  slots?: boolean
  /** Workspace: library parts UI shown above the prompt editor */
  renderParts?: (character: CharacterItem<TId>) => React.ReactNode
  /** Workspace: scene appearance control shown under the name */
  renderAppearance?: (character: CharacterItem<TId>) => React.ReactNode
  /** Workspace: hint shown right under the prompt editor */
  renderPromptHint?: (character: CharacterItem<TId>) => React.ReactNode
  /** Character LoRAs section shown under the negative prompt */
  renderLoras?: (character: CharacterItem<TId>) => React.ReactNode
  /** Show the position row (false for V3 models); aspect = width / height of the canvas */
  positions?: { aspect: number } | false
  /** Generation engine: ComfyUI shows a note above Position (spec §2.4) */
  engine?: 'nai' | 'comfyui'
}

export function CharactersEditor<TId extends string | number>({
  characters,
  onAdd,
  onUpdate,
  onNameBlur,
  onDuplicate,
  onMove,
  onReorder,
  onDelete,
  slots,
  renderParts,
  renderAppearance,
  renderPromptHint,
  renderLoras,
  positions,
  engine,
}: CharactersEditorProps<TId>) {
  const { t } = useTranslation()
  const [selectedId, setSelectedId] = useState<TId | null>(
    characters[0]?.id ?? null,
  )
  // A just-added id is selected before the data that contains it arrives
  const pendingIdRef = useRef<TId | null>(null)
  const wantNameFocusRef = useRef(false)
  const [focusTick, setFocusTick] = useState(0)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)

  // Optimistic chip order while a drag-reorder is being saved
  const [pendingOrder, setPendingOrder] = useState<Array<TId> | null>(null)
  const shown = useMemo(() => {
    if (!pendingOrder) return characters
    const byId = new Map(characters.map((c) => [c.id, c]))
    const out = pendingOrder
      .map((id) => byId.get(id))
      .filter((c): c is CharacterItem<TId> => !!c)
    return out.length === characters.length ? out : characters
  }, [characters, pendingOrder])
  function handleReorder(ids: Array<SortableId>) {
    if (!onReorder) return
    const next = ids as Array<TId>
    setPendingOrder(next)
    void Promise.resolve(onReorder(next)).finally(() => setPendingOrder(null))
  }

  const selected = characters.find((c) => c.id === selectedId) ?? null
  const selectedIndex = selected ? characters.indexOf(selected) : -1

  // "This character" for the Studio Agent's current-screen context
  const agentFocusName = selected?.name ?? null
  useEffect(() => {
    setAgentCharacterFocus(
      selected && agentFocusName !== null
        ? { id: selected.id, name: agentFocusName, index: selectedIndex }
        : null,
    )
  }, [selected?.id, agentFocusName, selectedIndex])
  useEffect(() => () => setAgentCharacterFocus(null), [])

  useEffect(() => {
    if (
      pendingIdRef.current !== null &&
      characters.some((c) => c.id === pendingIdRef.current)
    ) {
      pendingIdRef.current = null
    }
    if (characters.some((c) => c.id === selectedId)) return
    if (selectedId !== null && pendingIdRef.current === selectedId) return
    setSelectedId(characters[0]?.id ?? null)
  }, [characters, selectedId])

  useEffect(() => {
    if (!selected || !wantNameFocusRef.current) return
    wantNameFocusRef.current = false
    nameInputRef.current?.focus()
    nameInputRef.current?.select()
  }, [selected?.id, focusTick])

  function select(id: TId | undefined) {
    if (id === undefined) return
    pendingIdRef.current = id
    wantNameFocusRef.current = true
    setSelectedId(id)
    // The id may already be selected (list updated first): still re-run the focus effect
    setFocusTick((n) => n + 1)
  }

  // Rename: the menu hands focus back to its trigger when it closes, so the
  // name input takes focus from onCloseAutoFocus instead
  const renameRequestedRef = useRef(false)
  function focusName() {
    renameRequestedRef.current = true
  }
  function handleMenuCloseFocus(e: Event) {
    if (!renameRequestedRef.current) return
    renameRequestedRef.current = false
    e.preventDefault()
    nameInputRef.current?.focus()
    nameInputRef.current?.select()
  }

  return (
    <div className="space-y-3" data-characters-editor>
      <div className="flex items-center gap-2">
        <Label className="text-sm text-muted-foreground uppercase tracking-wider">
          {t('characters.title')}
        </Label>
        <Badge variant="secondary" className="text-xs">
          {characters.length}
        </Badge>
      </div>

      {characters.length === 0 ? (
        <div className="flex flex-col items-center py-6 text-center">
          <p className="text-sm text-muted-foreground mb-3">
            {t('characters.empty')}
          </p>
          <Button
            variant="outline"
            size="sm"
            data-character-add
            onClick={async () => select(await onAdd())}
          >
            <HugeiconsIcon icon={Add01Icon} className="size-4" />
            {t('characters.add')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <SortableList
            ids={shown.map((c) => c.id)}
            orientation="horizontal"
            onReorder={handleReorder}
            disabled={!onReorder}
          >
            {shown.map((char) => (
              <SortableRow
                key={char.id}
                id={char.id}
                className={cn(
                  'inline-flex h-7 max-w-[11rem] items-center rounded-full border pr-1 text-sm transition-colors',
                  onReorder ? 'pl-0.5' : 'pl-1',
                  char.id === selectedId
                    ? 'border-primary/50 bg-primary/15 text-foreground'
                    : 'border-border text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                )}
              >
                {onReorder && (
                  <DragHandle
                    className="size-5 rounded-full"
                    label={t('characters.dragToReorder', {
                      name: char.name || t('characters.unnamed'),
                    })}
                  />
                )}
                <button
                  type="button"
                  data-character-chip
                  aria-pressed={char.id === selectedId}
                  onClick={() => setSelectedId(char.id)}
                  className="min-w-0 truncate rounded-full px-2 py-0.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {char.name || t('characters.unnamed')}
                </button>
              </SortableRow>
            ))}
          </SortableList>
          <button
            type="button"
            data-character-add
            onClick={async () => select(await onAdd())}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
          >
            <HugeiconsIcon icon={Add01Icon} className="size-3.5" />
            {t('characters.add')}
          </button>
          {selected && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  title={t('characters.more')}
                  data-character-menu
                >
                  <HugeiconsIcon icon={MoreVerticalIcon} className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onCloseAutoFocus={handleMenuCloseFocus}
              >
                <DropdownMenuItem onSelect={focusName}>
                  {t('characters.rename')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={async () => select(await onDuplicate(selected.id))}
                >
                  {t('characters.duplicate')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={selectedIndex <= 0}
                  onSelect={() => onMove(selected.id, -1)}
                >
                  {t('characters.moveLeft')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={selectedIndex >= characters.length - 1}
                  onSelect={() => onMove(selected.id, 1)}
                >
                  {t('characters.moveRight')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => setDeleteOpen(true)}
                >
                  {t('common.delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}

      {selected && (
        <CharacterBody
          key={selected.id}
          character={selected}
          nameInputRef={nameInputRef}
          onUpdate={(patch) => onUpdate(selected.id, patch)}
          onNameBlur={() => onNameBlur?.(selected.id)}
          slots={slots}
          partsSlot={renderParts?.(selected)}
          appearanceSlot={renderAppearance?.(selected)}
          promptHint={renderPromptHint?.(selected)}
          lorasSlot={renderLoras?.(selected)}
          positions={positions}
          engine={engine}
          index={selectedIndex + 1}
        />
      )}

      {selected && (
        <ConfirmDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          title={t('workspace.deleteCharacter')}
          description={t('workspace.deleteCharacterDesc', {
            name: selected.name,
          })}
          onConfirm={() => onDelete(selected.id)}
        />
      )}
    </div>
  )
}

function CharacterBody<TId extends string | number>({
  character,
  nameInputRef,
  onUpdate,
  onNameBlur,
  slots,
  partsSlot,
  appearanceSlot,
  promptHint,
  lorasSlot,
  positions,
  engine,
  index,
}: {
  partsSlot?: React.ReactNode
  appearanceSlot?: React.ReactNode
  promptHint?: React.ReactNode
  lorasSlot?: React.ReactNode
  character: CharacterItem<TId>
  nameInputRef: React.RefObject<HTMLInputElement | null>
  onUpdate: (patch: CharacterPatch) => void
  onNameBlur?: () => void
  slots?: boolean
  positions?: { aspect: number } | false
  engine?: 'nai' | 'comfyui'
  index: number
}) {
  const { t } = useTranslation()
  const bundleNames = useBundleNames()
  const tagGallery = useTagGallery()
  const [negativeOpen, setNegativeOpen] = useState(!!character.negative)
  const [expand, setExpand] = useState<'prompt' | 'negative' | null>(null)

  const promptSlots = useMemo(
    () => (slots ? extractPlaceholders(character.prompt) : []),
    [slots, character.prompt],
  )
  const negativeSlots = useMemo(
    () => (slots ? extractPlaceholders(character.negative) : []),
    [slots, character.negative],
  )
  const slotNames = useMemo(
    () =>
      slots ? [...new Set([...promptSlots, ...negativeSlots])] : undefined,
    [slots, promptSlots, negativeSlots],
  )
  const name = character.name || t('characters.unnamed')

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label className="text-sm text-muted-foreground uppercase tracking-wider">
          {t('characters.name')}
        </Label>
        <Input
          ref={nameInputRef}
          value={character.name}
          onChange={(e) => onUpdate({ name: e.target.value })}
          onBlur={onNameBlur}
          placeholder={t('quickGenerate.characterName')}
          className="h-8 text-sm"
        />
      </div>

      {appearanceSlot}

      {positions && engine === 'comfyui' && (
        <p className="text-xs text-muted-foreground" data-comfy-position-note>
          {t('comfy.charsPositionNote')}
        </p>
      )}
      {positions && (
        <CharacterPositionField
          name={name}
          index={index}
          position={character.position}
          aspect={positions.aspect}
          onChange={(position) => onUpdate({ position })}
        />
      )}

      {partsSlot}

      <div className="space-y-1.5">
        <PromptEditorHeader
          label={t('characters.prompt')}
          uppercase
          onExpand={() => setExpand('prompt')}
          onOpenTagGallery={() =>
            tagGallery.openFor((tag) =>
              onUpdate({ prompt: appendTag(character.prompt, tag) }),
            )
          }
        />
        <LazyPromptEditor
          value={character.prompt}
          onChange={(v) => onUpdate({ prompt: v })}
          placeholder={t('quickGenerate.characterPrompt')}
          minHeight="200px"
          bundleNames={bundleNames}
          slotNames={slotNames}
          partsTokens={!!partsSlot}
        />
        {promptHint}
        <SlotBadges names={promptSlots} />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setNegativeOpen((o) => !o)}
            aria-expanded={negativeOpen}
            className="flex items-center gap-1 text-sm text-muted-foreground uppercase tracking-wider hover:text-foreground"
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                'size-4 transition-transform',
                !negativeOpen && '-rotate-90',
              )}
            />
            {t('characters.negative')}
            {!negativeOpen && !character.negative && (
              <span className="normal-case tracking-normal text-muted-foreground/60">
                {t('characters.emptyHint')}
              </span>
            )}
          </button>
          {negativeOpen && (
            <div className="flex gap-0.5">
              <button
                type="button"
                onClick={() =>
                  tagGallery.openFor((tag) =>
                    onUpdate({ negative: appendTag(character.negative, tag) }),
                  )
                }
                className="text-muted-foreground hover:text-foreground p-1 rounded transition-colors"
                title={t('tagGallery.panelTitle')}
              >
                <HugeiconsIcon icon={BookmarkCheck01Icon} className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => setExpand('negative')}
                className="text-muted-foreground hover:text-foreground p-1 rounded transition-colors"
                title={t('workspace.expandEditor')}
              >
                <HugeiconsIcon icon={ArrowExpand01Icon} className="size-4" />
              </button>
            </div>
          )}
        </div>
        {negativeOpen && (
          <>
            <LazyPromptEditor
              value={character.negative}
              onChange={(v) => onUpdate({ negative: v })}
              placeholder={t('quickGenerate.characterNegative')}
              minHeight="120px"
              bundleNames={bundleNames}
              slotNames={slotNames}
            />
            <SlotBadges names={negativeSlots} />
          </>
        )}
      </div>

      {lorasSlot}

      <ExpandedEditorDialog
        open={expand !== null}
        onOpenChange={(open) => {
          if (!open) setExpand(null)
        }}
        title={`${name} - ${
          expand === 'negative'
            ? t('characters.negative')
            : t('characters.prompt')
        }`}
        value={expand === 'negative' ? character.negative : character.prompt}
        onChange={(v) =>
          onUpdate(expand === 'negative' ? { negative: v } : { prompt: v })
        }
        bundleNames={bundleNames}
        partsTokens={!!partsSlot && expand !== 'negative'}
      />
      {tagGallery.dialog}
    </div>
  )
}

function SlotBadges({ names }: { names: Array<string> }) {
  if (names.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1">
      {names.map((p) => (
        <Badge key={p} variant="outline" className="text-xs">
          {`@{slot:${p}}`}
        </Badge>
      ))}
    </div>
  )
}

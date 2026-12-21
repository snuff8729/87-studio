import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'

/** Variable value input: commits on blur / Enter; empty = use the item default. */
export function VarInput({
  name,
  placeholder,
  value,
  onCommit,
}: {
  name: string
  placeholder: string
  value: string
  onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  // shortcuts are blocked only while typing here (Enter commits); a visible
  // input alone must not block Generate / the scene palette
  const [focused, setFocused] = useState(false)
  useEffect(() => setDraft(value), [value])
  const commit = () => {
    const next = draft.trim()
    if (next !== value) onCommit(next)
  }
  return (
    <label className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
      <span className="shrink-0">{name}</span>
      <Input
        value={draft}
        placeholder={placeholder}
        aria-label={name}
        data-outfit-var={name}
        data-block-shortcuts={focused || undefined}
        onFocus={() => setFocused(true)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setFocused(false)
          commit()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            setDraft(value)
            e.currentTarget.blur()
          }
        }}
        className="h-6 w-28 px-1.5 text-xs"
      />
    </label>
  )
}

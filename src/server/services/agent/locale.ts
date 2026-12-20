/**
 * Last UI language a session reported (`setSessionLocale`). Write tools label
 * targets in the session locale (ToolCtx.locale); undo adapters run without
 * a session, so their texts (e.g. in-use reasons) use this one.
 */
const g = globalThis as { __studioAgentLastLocale?: string }

export function noteLocale(locale: string): void {
  if (locale) g.__studioAgentLastLocale = locale
}

export function lastLocale(): string {
  return g.__studioAgentLastLocale ?? 'en'
}

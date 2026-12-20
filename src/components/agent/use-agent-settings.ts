import { useQuery } from '@tanstack/react-query'
import { getAgentSettings } from '@/server/functions/agent'

export const AGENT_SETTINGS_KEY = ['agent-settings'] as const

/** Agent connection + behaviour settings (API key masked). */
export function useAgentSettings() {
  return useQuery({
    queryKey: AGENT_SETTINGS_KEY,
    queryFn: () => getAgentSettings(),
    staleTime: 30_000,
  })
}

export function isConfigured(
  s: { baseUrl: string; model: string } | undefined,
): boolean {
  return !!s && s.baseUrl.trim() !== '' && s.model.trim() !== ''
}

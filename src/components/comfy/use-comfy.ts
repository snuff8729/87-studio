import { useQuery } from '@tanstack/react-query'
import {
  getComfySamplers,
  getComfySnapRefStatus,
  getComfyStatus,
  listRegisteredComfyWorkflows,
} from '@/server/functions/comfy'

export const COMFY_STATUS_KEY = ['comfy-status']
export const COMFY_WORKFLOWS_KEY = ['comfy-workflows']
export const COMFY_SAMPLERS_KEY = ['comfy-samplers']
export const COMFY_SNAPREF_KEY = ['comfy-snapref']

/** Settings › ComfyUI: folder, address, connection, nodes, registered workflows. Re-checked on every mount. */
export function useComfyStatus() {
  return useQuery({
    queryKey: COMFY_STATUS_KEY,
    queryFn: () => getComfyStatus(),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })
}

/** Registered workflows with fresh status + connected pins (Params workflow Select). */
export function useRegisteredWorkflows(enabled = true) {
  return useQuery({
    queryKey: COMFY_WORKFLOWS_KEY,
    queryFn: () => listRegisteredComfyWorkflows(),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    enabled,
  })
}

/** ComfyUI KSampler sampler/scheduler lists (offline: last good lists, or null). */
export function useComfySamplers(enabled = true) {
  return useQuery({
    queryKey: COMFY_SAMPLERS_KEY,
    queryFn: () => getComfySamplers(),
    staleTime: 60_000,
    enabled,
  })
}

/** SnapRef (Anima / Moss) install & adapter capabilities from ComfyUI. */
export function useComfySnapRefStatus(enabled = true) {
  return useQuery({
    queryKey: COMFY_SNAPREF_KEY,
    queryFn: () => getComfySnapRefStatus(),
    staleTime: 30_000,
    enabled,
  })
}

export { issueLines, notReadyLines } from '@/lib/comfy-issue-text'

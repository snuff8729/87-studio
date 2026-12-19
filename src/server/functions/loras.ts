import { createServerFn } from '@tanstack/react-start'
import {
  getLoraDetail,
  getLoraNameList,
  listLoraItems,
  rereadLoraInfo,
  updateLoraInfo,
} from '../services/lora-library'
import type { LoraTrigger } from '@/lib/lora-meta'

export type { LoraListItem, LoraAvailability } from '../services/lora-library'

/**
 * LoRAs ComfyUI can load (ComfyUI connected → its LoraLoader list, else the
 * `<comfy_dir>/models/loras` folder) plus info rows whose file is gone
 * (`missing`). `available: 'none'` + `reason` when neither is there.
 */
export const listLoras = createServerFn({ method: 'GET' }).handler(() =>
  listLoraItems(),
)

/** One LoRA: list fields + file size, base model hint, recent images. */
export const getLora = createServerFn({ method: 'GET' })
  .inputValidator((data: { name: string }) => data)
  .handler(({ data }) => getLoraDetail(data.name))

/** Edit LoRA info (row created on first edit). Omitted fields stay. */
export const updateLora = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      name: string
      triggers?: Array<LoraTrigger>
      defaultStrength?: number
      memo?: string | null
      thumbnailImageId?: number | null
    }) => data,
  )
  .handler(({ data }) => updateLoraInfo(data))

/** Re-read keywords from the file (user keywords kept). */
export const rereadLoraMeta = createServerFn({ method: 'POST' })
  .inputValidator((data: { name: string }) => data)
  .handler(({ data }) => rereadLoraInfo(data.name))

/** Names for the "file missing" check; `null` = unknown → no warning. */
export const getLoraNames = createServerFn({ method: 'GET' }).handler(
  async () => ({ names: await getLoraNameList() }),
)

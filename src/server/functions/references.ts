import { createServerFn } from '@tanstack/react-start'
import { getProjectReferences } from '../services/reference'
import * as referenceWrites from '../services/writes/references'

export const uploadReference = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      projectId: number | null
      type: 'vibe' | 'precise' | 'snapref'
      imageBase64: string
    }) => data,
  )
  .handler(async ({ data }) =>
    referenceWrites.createReference({
      projectId: data.projectId,
      type: data.type,
      image: Buffer.from(data.imageBase64, 'base64'),
    }),
  )

export const listReferences = createServerFn({ method: 'GET' })
  .inputValidator((projectId: number | null) => projectId)
  .handler(async ({ data: projectId }) => {
    return getProjectReferences(projectId)
  })

export const updateReference = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      id: number
      strength?: number
      informationExtracted?: number
      fidelity?: number
      referenceMode?: string
      enabled?: number
    }) => data,
  )
  .handler(async ({ data }) => referenceWrites.updateReference(data))

export const deleteReference = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => referenceWrites.deleteReference(id))

export const reorderReferences = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { projectId: number | null; orderedIds: Array<number> }) => data,
  )
  .handler(async ({ data }) =>
    referenceWrites.reorderReferences({ orderedIds: data.orderedIds }),
  )

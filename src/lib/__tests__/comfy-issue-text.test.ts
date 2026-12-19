import { describe, expect, it } from 'vitest'
import { issueLines, notReadyLines } from '../comfy-issue-text'
import { describeIssues } from '../comfy-workflow-check'
import { createT } from '../i18n/t'
import type { WorkflowIssue } from '../comfy-types'

const ko = createT('ko')
const en = createT('en')

const issues: Array<WorkflowIssue> = [
  { code: 'noInput' },
  { code: 'notSaved' },
  { code: 'staleSave' },
  { code: 'missingNode', nodeId: '12', nodeType: 'Foo' },
  {
    code: 'badValue',
    nodeId: '7',
    nodeType: 'LoraLoader',
    input: 'lora_name',
    value: 'x.safetensors',
  },
  { code: 'missingFile' },
  { code: 'multipleInputs' },
]

describe('issueLines', () => {
  it('matches the server Korean wording (describeIssues)', () => {
    expect(issueLines(issues, ko)).toEqual(describeIssues(issues))
  })

  it('is localized and caps at max + "N more"', () => {
    expect(issueLines(issues, en, 2)).toEqual([
      'No 87 input node',
      'Open it in ComfyUI and save',
      '+4 more',
    ])
  })
})

describe('notReadyLines', () => {
  it('parses COMFY_WORKFLOW_NOT_READY:<json> (also wrapped)', () => {
    const err = new Error(
      'COMFY_WORKFLOW_NOT_READY:' + JSON.stringify([{ code: 'missingFile' }]),
    )
    expect(notReadyLines(err, ko)).toEqual(['파일 없음'])
    expect(
      notReadyLines(new Error('Server error: ' + err.message), ko),
    ).toEqual(['파일 없음'])
  })

  it('never shows raw JSON; other errors are null', () => {
    expect(
      notReadyLines(new Error('COMFY_WORKFLOW_NOT_READY:{bad'), en),
    ).toEqual(['The workflow is not ready'])
    expect(notReadyLines(new Error('boom'), en)).toBeNull()
    expect(notReadyLines(undefined, en)).toBeNull()
  })
})

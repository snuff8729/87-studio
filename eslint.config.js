//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'

export default [
  // ComfyUI browser extension (loaded by ComfyUI, not app code)
  { ignores: ['comfy-nodes/**/web/*.js'] },
  // build output and the untyped config files (not in tsconfig)
  { ignores: ['.output/**', 'eslint.config.js', 'prettier.config.js'] },
  ...tanstackConfig,
  {
    rules: {
      // tsconfig has no `noUncheckedIndexedAccess`, so indexed reads (arr[i],
      // record[key], JSON.parse results) are typed as always-defined. The
      // defensive `?.` / `??` guards on them are intentional runtime safety.
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },
]

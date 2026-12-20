/** Assistant text: GitHub-flavoured markdown, links open in a new tab. */
import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Components } from 'react-markdown'
import { cn } from '@/lib/utils'

const components: Components = {
  a: ({ node: _node, ...props }) => (
    <a
      {...props}
      target="_blank"
      rel="noreferrer noopener"
      className="text-primary underline underline-offset-2 hover:opacity-80"
    />
  ),
  p: ({ node: _node, ...props }) => (
    <p {...props} className="my-2 first:mt-0 last:mb-0" />
  ),
  ul: ({ node: _node, ...props }) => (
    <ul {...props} className="my-2 list-disc space-y-1 pl-5" />
  ),
  ol: ({ node: _node, ...props }) => (
    <ol {...props} className="my-2 list-decimal space-y-1 pl-5" />
  ),
  h1: ({ node: _node, ...props }) => (
    <h3 {...props} className="mt-3 mb-1.5 text-base font-semibold" />
  ),
  h2: ({ node: _node, ...props }) => (
    <h3 {...props} className="mt-3 mb-1.5 text-[15px] font-semibold" />
  ),
  h3: ({ node: _node, ...props }) => (
    <h4 {...props} className="mt-3 mb-1 text-sm font-semibold" />
  ),
  blockquote: ({ node: _node, ...props }) => (
    <blockquote
      {...props}
      className="my-2 border-l-2 border-border pl-3 text-muted-foreground"
    />
  ),
  hr: () => <hr className="my-3 border-border" />,
  table: ({ node: _node, ...props }) => (
    <div className="my-2 overflow-x-auto">
      <table {...props} className="w-full border-collapse text-xs" />
    </div>
  ),
  th: ({ node: _node, ...props }) => (
    <th
      {...props}
      className="border-b border-border px-2 py-1 text-left font-medium text-muted-foreground"
    />
  ),
  td: ({ node: _node, ...props }) => (
    <td {...props} className="border-b border-border/50 px-2 py-1 align-top" />
  ),
  pre: ({ node: _node, ...props }) => (
    <pre
      {...props}
      className="my-2 overflow-x-auto rounded-md border bg-muted/40 p-2.5 font-mono text-xs leading-relaxed"
    />
  ),
  code: ({ node: _node, className, ...props }) => {
    const block = /language-/.test(className ?? '')
    return (
      <code
        {...props}
        className={cn(
          'font-mono',
          block ? className : 'rounded bg-muted px-1 py-0.5 text-[0.85em]',
        )}
      />
    )
  },
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="text-sm leading-relaxed break-words text-foreground select-text">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})

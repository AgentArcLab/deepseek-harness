/** The transcript scroller never exposes horizontal scrollable overflow. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/client/chat/${name}`, import.meta.url)), 'utf8')

const rule = (css: string, selector: string): string => {
  const start = css.indexOf(`${selector} {`)
  return css.slice(start, css.indexOf('}', start) + 1)
}

describe('Transcript scroll overflow', () => {
  it('clips the horizontal axis in both scrollport modes', () => {
    // The text-interaction surface is absolutely positioned inside the message
    // column and can reach past its right edge; an `auto` horizontal axis turns
    // that into a scroll range whose appearance and resolution jitter the
    // transcript while the tail is pinned.
    const css = read('ChatView.module.css')
    expect(rule(css, '.scroll')).toMatch(/overflow-x:\s*clip/)
    expect(rule(css, '.scroll:is(:global([data-conversation-scroll]) *)')).toMatch(/overflow-x:\s*clip/)
  })

  it('marks the Chat-owned inline-size viewport used by wide markdown tables', () => {
    expect(read('ChatView.tsx')).toContain('ref={listRef} className={css.scroll} tabIndex={-1} data-markdown-table-layout-root="true"')
    expect(rule(read('ChatView.module.css'), '.scroll')).toMatch(/container-type:\s*inline-size/)
    expect(read('AssistantMarkdown.module.css')).toMatch(/calc\(\(100cqw - var\(--dsh-chat-content-width\)\) \/ 2\)/)
  })

})

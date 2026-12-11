import { open as openUrl } from '@tauri-apps/plugin-shell'
import ReactMarkdown from 'react-markdown'
import rehypeRaw from 'rehype-raw'

import { showNotice } from '@/services/notice-service'

type Tree = Parameters<ReturnType<typeof rehypeRaw>>[0]
type Child = Tree['children'][number]
type Element = Extract<Child, { type: 'element' }>

const blocked = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'noscript'])
const elements = [
  'p', 'br', 'span', 'div', 'strong', 'b', 'em', 'i', 'u', 's', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'img',
  'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'hr',
]

// After HTML parsing, a panel-escaped anchor is a text node. Reparse only
// link tokens, leaving code examples and ordinary text in their original form.
const anchorToken = /<a\s+(?:[^"'>]|"[^"]*"|'[^']*')*>|<\/a\s*>/gi
function announcementMarkup(): ReturnType<typeof rehypeRaw> {
  return (tree, file) => {
    let reparse = false
    const visit = (parent: Tree | Element, inCode = false) => {
      const children: Tree['children'] = []
      for (const child of parent.children) {
        if (child.type === 'element') {
          if (blocked.has(child.tagName)) continue
          visit(child, inCode || ['a', 'code', 'pre'].includes(child.tagName))
        }
        if (child.type !== 'text' || inCode) {
          children.push(child)
          continue
        }
        let start = 0
        for (const match of child.value.matchAll(anchorToken)) {
          const index = match.index!
          if (index > start) children.push({ type: 'text', value: child.value.slice(start, index) })
          children.push({ type: 'raw', value: match[0] })
          start = index + match[0].length
          reparse = true
        }
        if (start === 0) children.push(child)
        else if (start < child.value.length) children.push({ type: 'text', value: child.value.slice(start) })
      }
      parent.children = children as typeof parent.children
    }
    visit(tree)
    return reparse ? rehypeRaw()(tree, file) : tree
  }
}

function webAddress(href: string | undefined, baseUrl: string) {
  if (!href?.trim() || href.startsWith('#')) return
  try {
    const target = new URL(href, baseUrl)
    if (['http:', 'https:'].includes(target.protocol) && !target.username && !target.password) return target.href
  } catch { /* Leave malformed links as readable text. */ }
}

export function AnnouncementBody({ content, baseUrl }: { content: string; baseUrl: string }) {
  return (
    <ReactMarkdown
      rehypePlugins={[rehypeRaw, announcementMarkup]}
      allowedElements={elements}
      unwrapDisallowed
      components={{
        a: ({ href, children }) => {
          const url = webAddress(href, baseUrl)
          if (!url) return <span>{children}</span>
          return <a href={url} onClick={event => {
            event.preventDefault()
            void openUrl(url).catch(error => showNotice.error('公告链接打开失败', error))
          }}>{children}</a>
        },
      }}
    >{content}</ReactMarkdown>
  )
}

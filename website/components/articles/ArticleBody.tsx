import Image from 'next/image'
import Link from 'next/link'
import { Fragment } from 'react'
import { parseArticleBody, type ArticleInline } from '@freshbazar/shared-types'

/** Pictures next/image may load; anything else is left out rather than breaking the page. */
export function isStoredPicture(url: string | null | undefined): url is string {
  return Boolean(url && /^(https:\/\/[a-z0-9-]+\.supabase\.co\/|https?:\/\/localhost[:/])/i.test(url))
}

function Inline({ content }: { content: ArticleInline[] }) {
  return (
    <>
      {content.map((part, i) => {
        if (part.type === 'text') {
          return part.bold ? <strong key={i}>{part.text}</strong> : <Fragment key={i}>{part.text}</Fragment>
        }
        const className = 'font-medium text-primary-700 underline underline-offset-4 hover:text-primary-800'
        // A bare address reads left to right, also inside Urdu text.
        const text = part.text === part.href ? <bdi dir="ltr">{part.text}</bdi> : part.text
        if (part.href.startsWith('/')) return <Link key={i} href={part.href} className={className}>{text}</Link>
        const web = /^https?:/i.test(part.href)
        return (
          <a key={i} href={part.href} className={className} {...(web ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
            {text}
          </a>
        )
      })}
    </>
  )
}

/** The typed text as headings, paragraphs, lists and pictures. React elements only — never HTML from the text. */
export default function ArticleBody({ body }: { body: string }) {
  return (
    <div className="space-y-5 break-words">
      {parseArticleBody(body).map((block, i) => {
        switch (block.type) {
          case 'heading':
            return block.level === 2 ? (
              <h2 key={i} className="pt-3 text-2xl font-bold text-gray-900"><Inline content={block.content} /></h2>
            ) : (
              <h3 key={i} className="pt-2 text-xl font-semibold text-gray-900"><Inline content={block.content} /></h3>
            )
          case 'list': {
            const items = block.items.map((item, j) => <li key={j}><Inline content={item} /></li>)
            return block.ordered ? (
              <ol key={i} start={block.start} className="list-decimal space-y-2 ps-7">{items}</ol>
            ) : (
              <ul key={i} className="list-disc space-y-2 ps-7">{items}</ul>
            )
          }
          case 'image':
            if (!isStoredPicture(block.url)) return null
            return (
              <figure key={i}>
                <Image
                  src={block.url}
                  alt={block.caption}
                  width={1200}
                  height={800}
                  sizes="(max-width: 768px) 100vw, 768px"
                  className="h-auto w-full rounded-2xl"
                />
                {block.caption && <figcaption className="mt-2 text-center text-sm text-gray-500">{block.caption}</figcaption>}
              </figure>
            )
          default:
            return <p key={i} className="whitespace-pre-line"><Inline content={block.content} /></p>
        }
      })}
    </div>
  )
}

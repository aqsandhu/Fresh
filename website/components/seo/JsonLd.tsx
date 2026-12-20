import { serializeLd } from '@/lib/seo/structuredData'

type Json = Record<string, unknown>

/**
 * Structured data for search engines, rendered into the server HTML.
 * Pass null / undefined entries freely — they are skipped.
 */
export default function JsonLd({ data }: { data: Json | null | undefined | (Json | null | undefined)[] }) {
  const list = (Array.isArray(data) ? data : [data]).filter((d): d is Json => Boolean(d))
  if (list.length === 0) return null
  return (
    <>
      {list.map((entry, i) => (
        <script
          key={i}
          type="application/ld+json"
          // Safe: serializeLd escapes "<", so no value can end the script tag.
          dangerouslySetInnerHTML={{ __html: serializeLd(entry) }}
        />
      ))}
    </>
  )
}

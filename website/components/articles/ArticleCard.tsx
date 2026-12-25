import Link from 'next/link'
import { ARTICLE_KIND_LABELS, articleDate, type ApiArticleCard } from '@freshbazar/shared-types'
import SmartImage from '@/components/ui/SmartImage'
import { isStoredPicture } from './ArticleBody'

const KIND_STYLE: Record<ApiArticleCard['kind'], string> = {
  info: 'bg-blue-50 text-blue-800',
  blog: 'bg-primary-50 text-primary-800',
  offer: 'bg-amber-100 text-amber-900',
}

export function KindBadge({ kind, language }: Pick<ApiArticleCard, 'kind' | 'language'>) {
  return (
    <span className={`inline-block rounded-full px-3 py-0.5 text-xs font-semibold ${KIND_STYLE[kind]}`}>
      {ARTICLE_KIND_LABELS[kind][language]}
    </span>
  )
}

export default function ArticleCard({ article: a }: { article: ApiArticleCard }) {
  const urdu = a.language === 'ur'
  return (
    <Link
      href={`/blog/${a.slug}`}
      lang={a.language}
      dir={urdu ? 'rtl' : 'ltr'}
      className="group flex h-full flex-col overflow-hidden text-start rounded-2xl border border-gray-100 bg-white shadow-sm transition-shadow hover:shadow-md"
    >
      {isStoredPicture(a.cover_url) && (
        <div className="relative aspect-[16/9] w-full bg-gray-100">
          <SmartImage src={a.cover_url} alt="" fill sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 400px" className="object-cover" fallback={null} />
        </div>
      )}
      <div className="flex flex-1 flex-col p-5">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
          <KindBadge kind={a.kind} language={a.language} />
          <span>{articleDate(a.published_at, a.language)}</span>
        </div>
        <h3 className={`text-lg font-bold text-gray-900 group-hover:text-primary-700 ${urdu ? 'font-urdu leading-loose' : ''}`}>{a.title}</h3>
        {a.excerpt && <p className={`mt-2 line-clamp-3 text-sm text-gray-600 ${urdu ? 'font-urdu leading-loose' : ''}`}>{a.excerpt}</p>}
        {a.kind === 'offer' && a.offer_ends_on && (
          <p className={`mt-3 text-sm font-semibold text-amber-800 ${urdu ? 'font-urdu leading-loose' : ''}`}>
            {urdu ? `آخری دن: ${articleDate(a.offer_ends_on, 'ur')}` : `Last day: ${articleDate(a.offer_ends_on, 'en')}`}
          </p>
        )}
      </div>
    </Link>
  )
}

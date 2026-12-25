import React from 'react';
import { articleDate, parseArticleBody, type ArticleInline } from '@/lib/articleBody';

const Inline: React.FC<{ content: ArticleInline[] }> = ({ content }) => (
  <>
    {content.map((p, i) =>
      p.type === 'link' ? (
        // The words only: a click while writing must not leave the form.
        <span key={i} className="text-primary-700 underline" title={p.href}>{p.text}</span>
      ) : p.bold ? <strong key={i}>{p.text}</strong> : <React.Fragment key={i}>{p.text}</React.Fragment>
    )}
  </>
);

/** How customers will see the post. Built from text, like the website does — never as HTML. */
export const ArticlePreview: React.FC<{
  title: string; body: string; coverUrl: string; language: 'ur' | 'en'; offerEndsOn: string;
}> = ({ title, body, coverUrl, language, offerEndsOn }) => {
  const urdu = language === 'ur';
  return (
    <div dir={urdu ? 'rtl' : 'ltr'} lang={language} data-testid="article-preview"
      className={`rounded-lg border border-gray-200 bg-white p-5 text-start text-gray-800 space-y-4 break-words ${urdu ? 'leading-9' : 'leading-7'}`}>
      <h2 className="text-2xl font-bold text-gray-900">{title || (urdu ? 'عنوان' : 'Title')}</h2>
      {offerEndsOn && (
        <p className="rounded bg-amber-100 px-3 py-1 font-semibold text-amber-900">
          {urdu ? 'آخری دن:' : 'Last day:'} {articleDate(offerEndsOn, language)}
        </p>
      )}
      {coverUrl && <img src={coverUrl} alt="" className="w-full rounded-lg" />}
      {parseArticleBody(body).map((b, i) => {
        if (b.type === 'heading') return b.level === 2 ? <h3 key={i} className="text-xl font-bold"><Inline content={b.content} /></h3> : <h4 key={i} className="text-lg font-semibold"><Inline content={b.content} /></h4>;
        if (b.type === 'image') return <figure key={i}><img src={b.url} alt={b.caption} className="w-full rounded-lg" />{b.caption && <figcaption className="text-center text-sm text-gray-500">{b.caption}</figcaption>}</figure>;
        if (b.type === 'list') {
          const items = b.items.map((it, j) => <li key={j}><Inline content={it} /></li>);
          return b.ordered ? <ol key={i} start={b.start} className="list-decimal ps-7">{items}</ol> : <ul key={i} className="list-disc ps-7">{items}</ul>;
        }
        return <p key={i} className="whitespace-pre-line"><Inline content={b.content} /></p>;
      })}
    </div>
  );
};

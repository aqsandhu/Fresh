// The typed text of an info page / blog post becomes blocks, never HTML.
import { articleDate, parseArticleBody, parseInline, safeHref } from '@freshbazar/shared-types'

describe('safeHref', () => {
  it('lets through our own pages, web pages, phone and e-mail', () => {
    for (const ok of ['/products', '/blog/x?y=1', 'https://a.pk', 'http://a.pk/x?y=1#z', 'tel:+92-345-1234567', 'mailto:a@b.pk']) expect(safeHref(ok)).toBe(ok)
  })
  it('refuses everything that could run or go somewhere hidden', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' java\nscript:x', 'data:text/html,x', 'vbscript:x', '//evil.example', '/\\evil.example', 'https://bank.pk@evil.example', 'https:evil', 'file:///etc', '']) {
      expect(safeHref(bad)).toBeNull()
    }
  })
})

describe('parseInline', () => {
  it('bold, links and bare addresses; the full stop stays outside the address', () => {
    expect(parseInline('ab **c** [دکان](/products) https://a.pk/x۔ end')).toEqual([
      { type: 'text', text: 'ab ' },
      { type: 'text', text: 'c', bold: true },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'دکان', href: '/products' },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'https://a.pk/x', href: 'https://a.pk/x' },
      { type: 'text', text: '۔ end' },
    ])
  })
  it('a dangerous link becomes plain words', () => {
    expect(parseInline('[click](javascript:alert(1))')).toEqual([{ type: 'text', text: 'click)' }])
  })
  it('keeps signs that are not markup', () => {
    expect(parseInline('5 * 3 ** 2 [x] <b>')).toEqual([{ type: 'text', text: '5 * 3 ** 2 [x] <b>' }])
  })
})

describe('parseArticleBody', () => {
  it('headings, paragraphs with line breaks, lists, pictures', () => {
    const blocks = parseArticleBody('# Top\n\nline 1\nline 2\n- a\n- b\n3. c\n4. d\n### Small\n![سیب](https://x.supabase.co/a.jpg)\nend')
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'heading', 'image', 'paragraph'])
    expect(blocks[1]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'line 1\nline 2' }] })
    expect(blocks[2]).toMatchObject({ ordered: false, items: [[{ text: 'a' }], [{ text: 'b' }]] })
    expect(blocks[3]).toMatchObject({ ordered: true, start: 3 })
    expect(blocks[4]).toMatchObject({ level: 3 })
    expect(blocks[5]).toEqual({ type: 'image', url: 'https://x.supabase.co/a.jpg', caption: 'سیب' })
  })
  it('nothing, and very long hostile text, are quick', () => {
    expect(parseArticleBody(null)).toEqual([])
    const t = Date.now()
    parseArticleBody('**['.repeat(7000))
    parseArticleBody(`${'[a]('.repeat(5000)}`)
    expect(Date.now() - t).toBeLessThan(1500)
  })
})

it('dates are the day in Pakistan, in the language of the post', () => {
  expect(articleDate('2026-12-24T20:30:00Z', 'en')).toBe('25 December 2026')
  expect(articleDate('2026-12-31', 'ur')).toBe('31 دسمبر 2026')
  expect(articleDate('nonsense', 'en')).toBe('')
  expect(articleDate(null, 'en')).toBe('')
})

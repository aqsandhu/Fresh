// Info / blog / offers: what may be typed, the web address, the preview text,
// and which pictures may be used.
process.env.SUPABASE_URL = 'https://proj.supabase.co';
import { articleImagePath, bodyImageUrls, cleanText, excerptOf, plainBody, slugFor } from '../../src/utils/articles';
import { APP_WIDGET_DEFAULTS, mergeWidgetInput } from '../../src/utils/appWidget';

const OURS = 'https://proj.supabase.co/storage/v1/object/public/uploads/articles/a1.jpg';

describe('typed text', () => {
  it('drops control and direction-override characters, keeps Urdu joiners and line breaks', () => {
    expect(cleanText('a\u0000b\u202Ec\r\nd')).toBe('abc\nd');
    expect(cleanText('می\u200Cروم')).toBe('می\u200Cروم');
    expect(cleanText(' two\n lines ', true)).toBe('two lines');
    expect(cleanText(undefined)).toBe('');
    expect(cleanText({ a: 1 })).toBe('[object Object]'); // hostile input stays a harmless string
  });
});

describe('web address', () => {
  it('comes from what was typed, else the title', () => {
    expect(slugFor('  Eid Offer! 2026 ', 'x', 'offer')).toBe('eid-offer-2026');
    expect(slugFor('', 'How to keep Palak fresh', 'blog')).toBe('how-to-keep-palak-fresh');
  });
  it('an Urdu title gets a short neutral address dated in Pakistan', () => {
    // 20:30 UTC on the 24th is already the 25th in Pakistan
    expect(slugFor('', 'پالک کو تازہ کیسے رکھیں', 'blog', new Date('2026-12-24T20:30:00Z'))).toMatch(/^blog-20261225-[a-z0-9]{4}$/);
    expect(slugFor('10%', '10% رعایت', 'offer')).toMatch(/^offer-\d{8}-[a-z0-9]{4}$/);
  });
  it('is never longer than allowed and never ends in a dash', () => {
    const s = slugFor('', `${'a'.repeat(99)} bcd`, 'info');
    expect(s.length).toBeLessThanOrEqual(100);
    expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});

describe('preview text', () => {
  it('has no markup in it', () => {
    expect(plainBody(`## عنوان\n- **آلو** تازہ\n1. [دکان](https://x.pk)\n![تصویر](${OURS})`)).toBe('عنوان آلو تازہ دکان');
  });
  it('uses the short description when there is one, and cuts a long text at a word', () => {
    expect(excerptOf({ summary: 'مختصر', body: 'لمبا' })).toBe('مختصر');
    const cut = excerptOf({ summary: '', body: 'word '.repeat(100) }, 20);
    expect(cut).toBe('word word word word…');
  });
});

describe('pictures', () => {
  it('only our own uploads count', () => {
    expect(articleImagePath(OURS)).toBe('articles/a1.jpg');
    expect(articleImagePath(OURS.replace('proj.supabase.co', 'evil.example'))).toBeNull();
    expect(articleImagePath(OURS.replace('articles/', 'products/'))).toBeNull();
    expect(articleImagePath(OURS.replace('articles/', 'articles/%2E%2E/products/'))).toBeNull();
    expect(articleImagePath('javascript:alert(1)')).toBeNull();
    expect(articleImagePath(null)).toBeNull();
  });
  it('finds every picture in the text once', () => {
    expect(bodyImageUrls(`![a](${OURS}) x ![b](${OURS}) ![](https://e.x/1.png)`)).toEqual([OURS, 'https://e.x/1.png']);
  });
});

describe('widget form', () => {
  it('keeps what was not sent, cuts long text, never leaves the title empty', () => {
    const now = { ...APP_WIDGET_DEFAULTS, message: 'old', article_id: 'x' };
    const next = mergeWidgetInput({ title: ' ', message_ur: 'ا'.repeat(500), article_id: '' }, now);
    expect(next.title).toBe('Fresh Bazar');
    expect(next.message).toBe('old');
    expect(next.message_ur).toHaveLength(140);
    expect(next.article_id).toBeNull();
  });
  it('the built-in text promises no price', () => {
    expect(`${APP_WIDGET_DEFAULTS.message} ${APP_WIDGET_DEFAULTS.message_ur}`).not.toMatch(/\d|free/i);
  });
});

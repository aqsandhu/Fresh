import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bold, Eye, Heading, Image as ImageIcon, Link as LinkIcon, List, Loader2, PenLine, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { articleService, type Article, type ArticleInput } from '@/services/article.service';
import { safeHref } from '@/lib/articleBody';
import { pktToday } from '@/lib/pktDate';
import { ArticlePreview } from './ArticlePreview';

const MAX_PICTURE_BYTES = 5 * 1024 * 1024;

type Form = Omit<ArticleInput, 'status'>;
const EMPTY: Form = { kind: 'offer', language: 'ur', title: '', slug: '', summary: '', body: '', coverUrl: '', offerEndsOn: '', cityId: '' };

const fromArticle = (a: Article): Form => ({
  kind: a.kind, language: a.language, title: a.title, slug: a.slug, summary: a.summary,
  body: a.body ?? '', coverUrl: a.coverUrl ?? '', offerEndsOn: a.offerEndsOn ?? '',
});

interface Props {
  /** null = a new post. */
  articleId: string | null;
  isSuperAdmin: boolean;
  /** May look but not change (content.view only). */
  readOnly?: boolean;
  city: { id: string; name: string } | null;
  onClose: () => void;
}

/** Loads the post first, so the form can never show (and save) an old or empty copy of it. */
export const ArticleEditor: React.FC<Props> = (props) => {
  const { data, isError, refetch } = useQuery({
    queryKey: ['admin-article', props.articleId],
    queryFn: () => articleService.get(props.articleId as string),
    enabled: props.articleId !== null,
    // Always the newest text: a cached copy would lose a colleague's change.
    staleTime: 0,
    gcTime: 0,
  });
  if (props.articleId !== null && !data) {
    return (
      <Modal isOpen onClose={props.onClose} title="Edit post" size="xl">
        {isError ? (
          <div role="alert" className="py-10 text-center">
            <p className="mb-3 text-gray-700">This post could not be loaded.</p>
            <Button onClick={() => refetch()}>Try again</Button>
          </div>
        ) : (
          <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-primary-600" /></div>
        )}
      </Modal>
    );
  }
  return <EditorForm {...props} opened={data ?? null} />;
};

const EditorForm: React.FC<Props & { opened: Article | null }> = ({ opened, isSuperAdmin, readOnly: viewer = false, city, onClose }) => {
  const queryClient = useQueryClient();
  // The version this form was filled from; background reloads never replace it.
  const [article] = useState(opened);
  const [start] = useState<Form>(() => (opened ? fromArticle(opened) : { ...EMPTY, cityId: city?.id ?? '' }));
  const [form, setForm] = useState<Form>(start);
  const readOnly = viewer || (article ? !article.canEdit : false);
  const [preview, setPreview] = useState(readOnly);
  const [uploading, setUploading] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const pictureRef = useRef<HTMLInputElement>(null);

  const published = article?.status === 'published';
  const dirty = !readOnly && JSON.stringify(form) !== JSON.stringify(start);
  const urdu = form.language === 'ur';
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((p) => ({ ...p, [key]: value }));

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const close = () => {
    if (dirty && !window.confirm('Close without saving? What you wrote will be lost.')) return;
    onClose();
  };

  const save = useMutation({
    mutationFn: (status: 'draft' | 'published') => {
      const { cityId, ...fields } = form;
      const input = { ...fields, offerEndsOn: form.kind === 'offer' ? form.offerEndsOn : '', status };
      return article
        ? articleService.update(article.id, { ...input, expectedUpdatedAt: article.updatedAt })
        : articleService.create({ ...input, ...(isSuperAdmin ? { cityId } : {}) });
    },
    onSuccess: ({ message }) => {
      toast.success(message);
      queryClient.invalidateQueries({ queryKey: ['admin-articles'] });
      queryClient.invalidateQueries({ queryKey: ['appWidgetSettings'] });
      onClose();
    },
  });

  /** Put text at the cursor (or around what is selected) and leave the cursor after it. */
  const insert = (make: (selected: string) => string, wholeLine = false) => {
    const el = bodyRef.current;
    const from = el?.selectionStart ?? form.body.length;
    const to = el?.selectionEnd ?? from;
    const before = form.body.slice(0, from);
    const lead = wholeLine && before && !before.endsWith('\n') ? '\n' : '';
    const text = lead + make(form.body.slice(from, to));
    set('body', before + text + form.body.slice(to));
    const at = from + text.length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at, at);
    });
  };

  const addLink = () => {
    const typed = window.prompt('Web address (https://…) or a page of this website (for example /products)');
    if (!typed) return;
    const href = safeHref(/^[\w-]+(\.[\w-]+)+/.test(typed.trim()) ? `https://${typed.trim()}` : typed);
    if (!href || /[()]/.test(href)) {
      toast.error('That address cannot be used. It should start with https:// or with /');
      return;
    }
    insert((s) => `[${s.trim() || (urdu ? 'یہاں دیکھیں' : 'See here')}](${href})`);
  };

  const pick = async (e: React.ChangeEvent<HTMLInputElement>, use: (url: string) => void) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      toast.error('Choose a JPG, PNG or WebP picture.');
      return;
    }
    if (file.size > MAX_PICTURE_BYTES) {
      toast.error('The picture is too large (5 MB at most).');
      return;
    }
    setUploading(true);
    try {
      use(await articleService.uploadImage(file));
    } catch {
      /* the api layer has said why */
    } finally {
      setUploading(false);
    }
  };

  const busy = save.isPending || uploading;
  const canSave = !busy && form.title.trim() !== '';
  const today = pktToday();
  const tools = [
    { label: 'Heading', icon: Heading, run: () => insert((s) => `## ${s || (urdu ? 'سرخی' : 'Heading')}\n`, true) },
    { label: 'Bold', icon: Bold, run: () => insert((s) => `**${s.trim() || (urdu ? 'موٹا لفظ' : 'bold')}**`) },
    { label: 'List', icon: List, run: () => insert((s) => `${(s || (urdu ? 'پہلی بات' : 'First point')).split('\n').map((l) => `- ${l}`).join('\n')}\n`, true) },
    { label: 'Link', icon: LinkIcon, run: addLink },
    { label: 'Add picture', icon: ImageIcon, run: () => pictureRef.current?.click() },
  ];

  return (
    <Modal
      isOpen
      onClose={close}
      title={readOnly ? (viewer ? 'Post' : 'Post for all cities (only the super admin can change it)') : article ? 'Edit post' : 'New post'}
      size="xl"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button variant="ghost" onClick={close} disabled={save.isPending}>{readOnly ? 'Close' : 'Cancel'}</Button>
          {!readOnly && (
            <>
              <Button variant="outline" disabled={!canSave} onClick={() => save.mutate('draft')}>
                {published ? 'Take off website and app' : 'Save as draft'}
              </Button>
              <Button disabled={!canSave || !form.body.trim()} isLoading={save.isPending} onClick={() => save.mutate('published')}>
                {published ? 'Save changes' : 'Publish'}
              </Button>
            </>
          )}
        </div>
      }
    >
      <fieldset disabled={readOnly || save.isPending} className="space-y-5">
        <legend className="sr-only">Post</legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Select
            label="What is it?"
            value={form.kind}
            onChange={(e) => set('kind', e.target.value as Form['kind'])}
            options={[{ value: 'offer', label: 'Offer' }, { value: 'info', label: 'Information' }, { value: 'blog', label: 'Blog post' }]}
          />
          <Select
            label="Language"
            value={form.language}
            onChange={(e) => set('language', e.target.value as Form['language'])}
            options={[{ value: 'ur', label: 'اردو (Urdu)' }, { value: 'en', label: 'English' }]}
          />
          {!article && isSuperAdmin ? (
            <Select
              label="Show in"
              value={form.cityId}
              onChange={(e) => set('cityId', e.target.value)}
              options={[{ value: '', label: 'All cities' }, ...(city ? [{ value: city.id, label: `Only ${city.name}` }] : [])]}
              helperText={city ? undefined : 'Choose a city at the top of the page to write for one city only.'}
            />
          ) : (
            <div>
              <p className="mb-1 text-sm font-medium text-gray-700">Shown in</p>
              <p className="py-2.5 text-gray-900">{article ? article.cityName ?? 'All cities' : city?.name ?? 'Your city'}</p>
            </div>
          )}
        </div>

        <Input label="Title" required dir="auto" maxLength={160} value={form.title} onChange={(e) => set('title', e.target.value)} />
        <Input
          label="Short description"
          dir="auto"
          maxLength={300}
          value={form.summary}
          onChange={(e) => set('summary', e.target.value)}
          helperText="One or two lines for the list and for Google. Left empty, the start of the text is used."
        />

        {form.kind === 'offer' && (
          <Input
            label="Last day of the offer"
            type="date"
            value={form.offerEndsOn}
            onChange={(e) => set('offerEndsOn', e.target.value)}
            helperText={
              form.offerEndsOn && form.offerEndsOn < today
                ? 'This day has passed, so customers will see "offer ended".'
                : 'After this day the offer leaves the list and the app widget by itself. Leave empty if it has no end.'
            }
          />
        )}

        <div>
          <p className="mb-1 text-sm font-medium text-gray-700">Main picture</p>
          <div className="flex flex-wrap items-center gap-3">
            {form.coverUrl && <img src={form.coverUrl} alt="Main" className="h-24 rounded-lg object-cover" />}
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => coverRef.current?.click()} leftIcon={<ImageIcon className="h-4 w-4" />}>
              {uploading ? 'Uploading…' : form.coverUrl ? 'Change picture' : 'Choose picture'}
            </Button>
            {form.coverUrl && (
              <Button type="button" variant="ghost" size="sm" onClick={() => set('coverUrl', '')} leftIcon={<Trash2 className="h-4 w-4" />}>Remove</Button>
            )}
          </div>
          <input ref={coverRef} type="file" aria-label="Main picture file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => pick(e, (url) => set('coverUrl', url))} />
          <input ref={pictureRef} type="file" aria-label="Picture for the text" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => pick(e, (url) => insert((s) => `![${s.trim()}](${url})\n`, true))} />
        </div>

        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="article-body" className="text-sm font-medium text-gray-700">Text</label>
            <div className="flex flex-wrap gap-1">
              {!preview && !readOnly && tools.map((t) => (
                <button key={t.label} type="button" onClick={t.run} disabled={busy} className="inline-flex items-center gap-1 rounded border border-gray-200 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                  <t.icon className="h-4 w-4" aria-hidden="true" /> {t.label}
                </button>
              ))}
              <button type="button" onClick={() => setPreview((v) => !v)} aria-pressed={preview} className="inline-flex items-center gap-1 rounded bg-gray-900 px-2 py-1 text-xs text-white">
                {preview ? <PenLine className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />} {preview ? 'Write' : 'Preview'}
              </button>
            </div>
          </div>
          {preview ? (
            <ArticlePreview title={form.title} body={form.body} coverUrl={form.coverUrl} language={form.language} offerEndsOn={form.kind === 'offer' ? form.offerEndsOn : ''} />
          ) : (
            <textarea
              id="article-body"
              ref={bodyRef}
              dir={urdu ? 'rtl' : 'ltr'}
              lang={form.language}
              rows={14}
              maxLength={20000}
              value={form.body}
              onChange={(e) => set('body', e.target.value)}
              placeholder={urdu ? 'یہاں لکھیں… نئی بات کے لیے ایک خالی لائن چھوڑیں۔' : 'Write here… Leave an empty line to start a new paragraph.'}
              className={`w-full rounded-lg border border-gray-300 px-4 py-3 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-primary-500 ${urdu ? 'leading-9' : 'leading-7'}`}
            />
          )}
        </div>

        <Input
          label="Web address (English letters)"
          dir="ltr"
          maxLength={100}
          value={form.slug}
          disabled={Boolean(article?.publishedAt)}
          onChange={(e) => set('slug', e.target.value)}
          placeholder="eid-offer"
          helperText={
            article?.publishedAt
              ? 'Fixed since the first publishing, so links people already have keep working.'
              : 'The end of the link: /blog/eid-offer. Left empty, one is made for you.'
          }
        />
      </fieldset>
    </Modal>
  );
};

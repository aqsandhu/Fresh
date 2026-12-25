import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Eye, Lightbulb, Loader2, Save, Smartphone, Undo2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useCityContext } from '@/context/CityContext';
import { articleService, type Article } from '@/services/article.service';
import { appWidgetService, type AppWidgetForm, type AppWidgetSettings } from '@/services/appWidget.service';

const KIND_LABEL: Record<Article['kind'], string> = { offer: 'Offer', info: 'Info', blog: 'Blog' };

/** The same words the app draws (customer-app/src/widgets/FreshBazarWidget.tsx). */
const WidgetMock: React.FC<{ title: string; message: string; messageUr: string; buttonText: string; hasLink: boolean }> = (w) => (
  <div data-testid="widget-preview" className="mx-auto max-w-xs rounded-3xl bg-green-700 p-4 shadow-lg">
    <p dir="auto" className="text-start text-sm font-bold text-white"><span aria-hidden="true">🥬 </span>{w.title || 'Fresh Bazar'}</p>
    {w.message && <p dir="auto" className="mt-2 text-start text-xs text-green-50">{w.message}</p>}
    {w.messageUr && <p className="mt-1 text-right text-xs text-green-50" dir="rtl">{w.messageUr}</p>}
    <span dir="auto" className="mt-3 inline-block rounded-full bg-white px-3 py-1 text-[11px] font-bold text-green-700">
      {w.buttonText || (w.hasLink ? 'تفصیل دیکھیں' : 'Shop Now')}
    </span>
  </div>
);

/**
 * What the customer app's home-screen widget shows: general (no city chosen,
 * super admin) or one city's own. The form appears only once THAT city's
 * values are here, so saving can never put one city's text into another.
 */
export const AppWidgetSettingsPanel: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const { selectedCityId } = useCityContext();
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ['appWidgetSettings', selectedCityId],
    queryFn: appWidgetService.get,
    staleTime: 0,
  });
  const ready = data && (data.cityId ?? '') === (selectedCityId ?? '');

  if (isError && !ready) {
    return (
      <Card>
        <div role="alert" className="py-10 text-center">
          <AlertCircle className="mx-auto mb-2 h-8 w-8 text-red-500" />
          <p className="mb-3 text-gray-700">The widget could not be loaded.</p>
          <Button onClick={() => refetch()}>Try again</Button>
        </div>
      </Card>
    );
  }
  if (!ready) {
    return (
      <div className="flex justify-center py-16" role="status" aria-label="Loading" aria-busy={isFetching}>
        <Loader2 className="h-7 w-7 animate-spin text-primary-600" />
      </div>
    );
  }
  return <WidgetEditor key={selectedCityId || 'all'} saved={data} canEdit={canEdit} />;
};

const formOf = (s: AppWidgetSettings): AppWidgetForm => ({
  enabled: s.enabled, title: s.title, message: s.message, messageUr: s.messageUr, buttonText: s.buttonText, articleId: s.articleId,
});

const WidgetEditor: React.FC<{ saved: AppWidgetSettings; canEdit: boolean }> = ({ saved, canEdit }) => {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<AppWidgetForm>(() => formOf(saved));
  const set = <K extends keyof AppWidgetForm>(key: K, value: AppWidgetForm[K]) => setForm((p) => ({ ...p, [key]: value }));

  // Only posts customers can open now can be put on the widget.
  const { data: posts } = useQuery({
    queryKey: ['admin-articles', 'for-widget', saved.cityId],
    queryFn: () => articleService.list({ status: 'published', limit: 100 }),
    enabled: canEdit,
  });
  const choices = (posts?.items ?? []).filter((a) => !a.offerEnded && (saved.cityId !== null || a.cityId === null));
  const current = saved.article && !choices.some((a) => a.id === saved.article?.id) ? saved.article : null;

  const done = (message: string) => (next: AppWidgetSettings) => {
    setForm(formOf(next));
    queryClient.invalidateQueries({ queryKey: ['appWidgetSettings'] });
    toast.success(message);
  };
  const update = useMutation({ mutationFn: appWidgetService.update, onSuccess: done('Widget saved') });
  const reset = useMutation({ mutationFn: appWidgetService.reset, onSuccess: done('This city shows the general widget again') });

  const choose = (id: string) => {
    const a = choices.find((x) => x.id === id);
    if (!a) {
      set('articleId', id || null);
      return;
    }
    // The post's own words, in the line of its language; still editable.
    setForm((p) => ({
      ...p,
      articleId: a.id,
      message: a.language === 'en' ? a.title.slice(0, 140) : '',
      messageUr: a.language === 'ur' ? a.title.slice(0, 140) : '',
    }));
  };

  const place = saved.cityId ? saved.cityName ?? 'this city' : 'all cities';
  const stale = saved.article !== null && !saved.article.live;
  const busy = update.isPending || reset.isPending;

  return (
    <div className="max-w-4xl space-y-6">
      <Card>
        <div className="flex items-start gap-3">
          <Smartphone className="mt-0.5 h-5 w-5 text-primary-600" />
          <div className="text-sm text-gray-600">
            <p className="font-semibold text-gray-900">
              {saved.cityId ? `Widget of ${place}` : 'General widget (every city that has none of its own)'}
            </p>
            {saved.cityId && (
              <p className="mt-1">
                {saved.hasOwn ? `${place} has its own widget.` : `${place} shows the general widget now. Saving here gives it one of its own.`}
              </p>
            )}
          </div>
        </div>
      </Card>

      {stale && (
        <div role="alert" className="flex gap-3 rounded-lg bg-amber-50 p-4 text-sm text-amber-900">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <p>
            &quot;<bdi>{saved.article?.title}</bdi>&quot; can no longer be opened (the offer ended or the post was taken down), so phones show
            &quot;<bdi>{saved.live.message || saved.live.messageUr || saved.live.title}</bdi>&quot; instead. Choose another post or change the text.
          </p>
        </div>
      )}

      <Card>
        <div className="mb-3 flex items-center gap-2 text-gray-700">
          <Eye className="h-5 w-5" /><h3 className="text-sm font-semibold uppercase tracking-wide">Preview</h3>
        </div>
        <WidgetMock {...form} hasLink={form.articleId !== null} />
        <p className="mt-2 text-center text-xs text-gray-500">
          {form.articleId ? 'A tap opens the chosen post in the app.' : 'A tap opens the app.'}
        </p>
      </Card>

      <Card>
        <form onSubmit={(e) => { e.preventDefault(); update.mutate(form); }}>
          <fieldset disabled={!canEdit || busy} className="space-y-5">
            <legend className="mb-3 text-lg font-medium text-gray-900">What the widget shows</legend>
            <label className="flex cursor-pointer items-center gap-3">
              <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} className="h-4 w-4 rounded text-green-600 focus:ring-green-500" />
              <span className="text-sm font-medium text-gray-900">Offer the widget to customers in {place}</span>
            </label>
            <Select
              label="Offer or information it opens"
              value={form.articleId ?? ''}
              onChange={(e) => choose(e.target.value)}
              options={[
                { value: '', label: 'None: a tap opens the shop' },
                ...(current ? [{ value: current.id, label: `${current.title}${current.live ? '' : ' (not available now)'}` }] : []),
                ...choices.map((a) => ({ value: a.id, label: `${KIND_LABEL[a.kind]}: ${a.title}` })),
              ]}
              helperText={choices.length === 0 ? 'Publish a post under Info & Blog first; it then appears here.' : 'Choosing one fills in its title below; change the words if you like.'}
            />
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <Input label="Widget title" dir="auto" maxLength={60} value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Fresh Bazar" helperText="Two or three words look best." />
              <Input label="Button" dir="auto" maxLength={24} value={form.buttonText} onChange={(e) => set('buttonText', e.target.value)} placeholder={form.articleId ? 'تفصیل دیکھیں' : 'Shop Now'} helperText="Left empty, the grey words are used." />
              <Input label="Line in Urdu" dir="rtl" maxLength={140} value={form.messageUr} onChange={(e) => set('messageUr', e.target.value)} placeholder="تازہ سبزیاں اور پھل، آپ کے دروازے پر" />
              <Input label="Line in English / Roman Urdu" dir="auto" maxLength={140} value={form.message} onChange={(e) => set('message', e.target.value)} placeholder="Taza sabzi aur phal, aap ke ghar tak" />
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-200 pt-4">
              {saved.cityId && saved.hasOwn && (
                <Button type="button" variant="outline" leftIcon={<Undo2 className="h-4 w-4" />}
                  onClick={() => { if (window.confirm(`Remove the widget text of ${place}? It will show the general widget again.`)) reset.mutate(); }}>
                  Use the general widget
                </Button>
              )}
              <Button type="submit" isLoading={update.isPending} leftIcon={<Save className="h-4 w-4" />}>Save widget</Button>
            </div>
          </fieldset>
        </form>
      </Card>

      <Card>
        <div className="mb-3 flex items-center gap-2"><Lightbulb className="h-5 w-5 text-amber-500" /><h3 className="font-semibold text-gray-900">Good to know</h3></div>
        <ul className="list-disc space-y-2 pl-5 text-sm text-gray-600">
          <li>Android does not let any app place a widget without the customer&apos;s agreement. The app asks by itself, once, with Android&apos;s own question; one tap on Add places it. Later they can add it from Profile, and remove it like any widget.</li>
          <li>Phones pick up a change when the app is opened, and otherwise by themselves within a few hours.</li>
          <li>When an offer&apos;s last day has passed, or its post is taken down, the widget stops showing it by itself.</li>
          <li>iPhones have no Fresh Bazar widget.</li>
        </ul>
      </Card>
    </div>
  );
};

export default AppWidgetSettingsPanel;

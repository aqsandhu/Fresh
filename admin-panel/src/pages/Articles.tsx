import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Loader2, Newspaper, Pencil, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Layout } from '@/components/layout';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/Select';
import { ArticleEditor } from '@/components/articles/ArticleEditor';
import { AppWidgetSettingsPanel } from '@/components/settings/AppWidgetSettingsPanel';
import { useAuthContext } from '@/context/AuthContext';
import { useCityContext } from '@/context/CityContext';
import { useDebounce } from '@/hooks/useDebounce';
import { articleDate } from '@/lib/articleBody';
import { hasPermission } from '@/lib/permissions';
import { articleService, type Article } from '@/services/article.service';

const KIND: Record<Article['kind'], { label: string; variant: 'info' | 'primary' | 'warning' }> = {
  info: { label: 'Information', variant: 'info' },
  blog: { label: 'Blog', variant: 'primary' },
  offer: { label: 'Offer', variant: 'warning' },
};

/** Info pages, blog posts and offers for the website and the app, and which of them the app widget shows. */
export const Articles: React.FC = () => {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  const { selectedCity, selectedCityId } = useCityContext();
  const isSuperAdmin = user?.role === 'super_admin';
  const canManage = isSuperAdmin || hasPermission(user?.permissions, 'content.manage');

  const [tab, setTab] = useState<'posts' | 'widget'>('posts');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [page, setPage] = useState(1);
  /** undefined = closed, null = new post, id = that post. */
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  useEffect(() => setPage(1), [kind, status, debouncedSearch, selectedCityId]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-articles', selectedCityId, kind, status, debouncedSearch, page],
    queryFn: () => articleService.list({ kind, status, search: debouncedSearch, page }),
  });

  const remove = useMutation({
    mutationFn: (a: Article) => articleService.remove(a.id),
    onSuccess: () => {
      toast.success('Post deleted');
      queryClient.invalidateQueries({ queryKey: ['admin-articles'] });
      queryClient.invalidateQueries({ queryKey: ['appWidgetSettings'] });
    },
  });

  const tabClass = (on: boolean) =>
    `px-4 py-2 rounded-md text-sm font-medium ${on ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`;
  const items = data?.items ?? [];

  return (
    <Layout
      title="Info & Blog"
      subtitle="Offers, information and blog posts for the website and the app"
      {...(tab === 'posts' ? { searchPlaceholder: 'Search by title…', onSearch: setSearch } : {})}
    >
      <div className="mb-6 inline-flex rounded-lg bg-gray-100 p-1" role="tablist">
        <button role="tab" aria-selected={tab === 'posts'} className={tabClass(tab === 'posts')} onClick={() => setTab('posts')}>Posts</button>
        <button role="tab" aria-selected={tab === 'widget'} className={tabClass(tab === 'widget')} onClick={() => setTab('widget')}>App widget</button>
      </div>

      {tab === 'widget' ? (
        <AppWidgetSettingsPanel canEdit={canManage} />
      ) : (
        <>
          <Card className="mb-4">
            <div className="flex flex-wrap items-end gap-4">
              <div className="w-44">
                <Select label="Type" value={kind} onChange={(e) => setKind(e.target.value)}
                  options={[{ value: '', label: 'All' }, { value: 'offer', label: 'Offers' }, { value: 'info', label: 'Information' }, { value: 'blog', label: 'Blog' }]} />
              </div>
              <div className="w-44">
                <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}
                  options={[{ value: '', label: 'All' }, { value: 'published', label: 'Published' }, { value: 'draft', label: 'Draft' }]} />
              </div>
              <p className="basis-full text-sm text-gray-500 sm:flex-1 sm:basis-0">
                {selectedCity ? `Posts of ${selectedCity.name} and the ones for all cities.` : 'Posts of every city.'} A change reaches the website within a minute or two.
              </p>
              {canManage && <Button onClick={() => setEditing(null)} leftIcon={<Plus className="h-4 w-4" />}>New post</Button>}
            </div>
          </Card>

          {isError ? (
            <Card>
              <div role="alert" className="py-10 text-center">
                <AlertCircle className="mx-auto mb-2 h-8 w-8 text-red-500" />
                <p className="mb-3 text-gray-700">The posts could not be loaded.</p>
                <Button onClick={() => refetch()}>Try again</Button>
              </div>
            </Card>
          ) : isLoading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-primary-600" /></div>
          ) : items.length === 0 ? (
            <Card>
              <div className="py-12 text-center text-gray-500">
                <Newspaper className="mx-auto mb-3 h-10 w-10 text-gray-300" />
                {kind || status || debouncedSearch ? 'No post matches.' : 'No posts yet. The website and the app show this section after the first one is published.'}
              </div>
            </Card>
          ) : (
            <ul className="space-y-3">
              {items.map((a) => (
                <li key={a.id}>
                  <Card>
                    <div className="flex flex-wrap items-start gap-4">
                      {a.coverUrl && <img src={a.coverUrl} alt="" className="h-16 w-24 rounded object-cover" />}
                      <div className="min-w-0 flex-1">
                        <h3 dir="auto" className="text-start font-semibold text-gray-900">{a.title}</h3>
                        <p dir="auto" className="mt-1 line-clamp-2 text-start text-sm text-gray-500">{a.excerpt}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <Badge size="sm" variant={KIND[a.kind].variant}>{KIND[a.kind].label}</Badge>
                          <Badge size="sm" variant={a.status === 'published' ? 'success' : 'default'}>{a.status === 'published' ? 'Published' : 'Draft'}</Badge>
                          <Badge size="sm">{a.cityName ?? 'All cities'}</Badge>
                          {a.offerEnded && <Badge size="sm" variant="error">Offer ended</Badge>}
                          <span className="text-xs text-gray-500">
                            {a.status === 'published' ? `Published ${articleDate(a.publishedAt, 'en')}` : `Changed ${articleDate(a.updatedAt, 'en')}`}
                            {a.offerEndsOn && !a.offerEnded ? ` · last day ${articleDate(a.offerEndsOn, 'en')}` : ''}
                          </span>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" onClick={() => setEditing(a.id)} leftIcon={<Pencil className="h-4 w-4" />}>
                          {canManage && a.canEdit ? 'Edit' : 'Open'}
                        </Button>
                        {canManage && a.canEdit && (
                          <Button size="sm" variant="ghost" aria-label={`Delete ${a.title}`} disabled={remove.isPending}
                            onClick={() => {
                              if (window.confirm(`Delete "${a.title}"? It cannot be brought back. To hide it for now, open it and take it off the website.`)) remove.mutate(a);
                            }}>
                            <Trash2 className="h-4 w-4 text-red-600" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}

          {data && data.totalPages > 1 && (
            <div className="mt-4 flex items-center justify-center gap-4">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-sm text-gray-600">Page {page} of {data.totalPages}</span>
              <Button size="sm" variant="outline" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </>
      )}

      {editing !== undefined && (
        <ArticleEditor
          key={editing ?? 'new'}
          articleId={editing}
          isSuperAdmin={isSuperAdmin}
          readOnly={!canManage}
          city={selectedCity ? { id: selectedCity.id, name: selectedCity.name } : null}
          onClose={() => setEditing(undefined)}
        />
      )}
    </Layout>
  );
};

export default Articles;

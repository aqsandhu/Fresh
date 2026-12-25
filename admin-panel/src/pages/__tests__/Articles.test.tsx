// Info & Blog: the list, writing and publishing a post, and what must never
// happen — saving over text that was not loaded, or losing what was written.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Articles } from '@/pages/Articles';
import { articleService } from '@/services/article.service';

const mockAuth = { user: { role: 'super_admin', permissions: [] as string[] } };
const mockCity = { selectedCity: null as null | { id: string; name: string }, selectedCityId: '' };
jest.mock('@/context/AuthContext', () => ({ useAuthContext: () => mockAuth }));
jest.mock('@/context/CityContext', () => ({ useCityContext: () => mockCity }));
jest.mock('@/components/layout', () => ({
  Layout: ({ title, children }: { title: string; children: React.ReactNode }) => <div><h1>{title}</h1>{children}</div>,
}));
jest.mock('@/components/settings/AppWidgetSettingsPanel', () => ({
  AppWidgetSettingsPanel: ({ canEdit }: { canEdit: boolean }) => <p>widget panel {String(canEdit)}</p>,
}));
jest.mock('react-hot-toast', () => {
  const t = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() });
  return { __esModule: true, default: t };
});
jest.mock('@/services/article.service', () => ({
  articleService: { list: jest.fn(), get: jest.fn(), create: jest.fn(), update: jest.fn(), remove: jest.fn(), uploadImage: jest.fn() },
}));

const toast = require('react-hot-toast').default;
const svc = articleService as jest.Mocked<typeof articleService>;
const offer = {
  id: 'a1', cityId: 'c1', cityName: 'Gujrat', kind: 'offer', language: 'ur', slug: 'test-offer', title: 'آزمائشی پیشکش', summary: '', excerpt: 'متن',
  coverUrl: null, status: 'published', publishedAt: '2026-12-20T05:00:00.000Z', offerEndsOn: '2026-12-22', offerEnded: true,
  createdAt: '2026-12-20T05:00:00.000Z', updatedAt: '2026-12-20T05:00:00.123Z', canEdit: true,
};
const forAll = { ...offer, id: 'a2', cityId: null, cityName: null, title: 'All cities post', kind: 'info', offerEndsOn: null, offerEnded: false, canEdit: false };
const page = (items: unknown[]) => ({ items, page: 1, totalPages: 1, total: items.length }) as any;
const card = async (title: string) => (await screen.findByText(title)).closest('li') as HTMLElement;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.user = { role: 'super_admin', permissions: [] };
  mockCity.selectedCity = null;
  mockCity.selectedCityId = '';
  svc.list.mockResolvedValue(page([offer, forAll]));
  svc.get.mockResolvedValue({ ...offer, body: 'پرانا متن' } as any);
  svc.create.mockResolvedValue({ article: offer, message: 'Published' } as any);
  svc.update.mockResolvedValue({ article: offer, message: 'Saved' } as any);
  svc.remove.mockResolvedValue(undefined);
  jest.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('the list', () => {
  it('shows city, state and an ended offer; a post for all cities cannot be edited or deleted by a city admin', async () => {
    render(<Articles />);
    const a = await card('آزمائشی پیشکش');
    expect(within(a).getByText('Gujrat')).toBeInTheDocument();
    expect(within(a).getByText('Offer ended')).toBeInTheDocument();
    const b = await card('All cities post');
    expect(within(b).getByText('All cities')).toBeInTheDocument();
    expect(within(b).getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(within(b).queryByRole('button', { name: /Delete/ })).toBeNull();
  });

  it('a failed load says so and can be tried again — it does not say "no posts"', async () => {
    svc.list.mockRejectedValueOnce(new Error('down'));
    render(<Articles />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByText(/No posts yet/)).toBeNull();
    fireEvent.click(button('Try again'));
    expect(await screen.findByText('All cities post')).toBeInTheDocument();
  });

  it('filters ask the server', async () => {
    render(<Articles />);
    await card('All cities post');
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'blog' } });
    await waitFor(() => expect(svc.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'blog', page: 1 })));
  });

  it('deleting asks first', async () => {
    (window.confirm as jest.Mock).mockReturnValueOnce(false);
    render(<Articles />);
    const del = within(await card('آزمائشی پیشکش')).getByRole('button', { name: /Delete/ });
    fireEvent.click(del);
    expect(svc.remove).not.toHaveBeenCalled();
    fireEvent.click(del);
    await waitFor(() => expect(svc.remove).toHaveBeenCalledWith('a1'));
  });

  it('someone who may only look gets no New, Delete or Save', async () => {
    mockAuth.user = { role: 'admin', permissions: ['content.view'] };
    render(<Articles />);
    const a = await card('آزمائشی پیشکش');
    expect(screen.queryByRole('button', { name: /New post/ })).toBeNull();
    fireEvent.click(within(a).getByRole('button', { name: 'Open' }));
    expect(await screen.findByTestId('article-preview')).toHaveTextContent('پرانا متن');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'App widget' }));
    expect(screen.getByText('widget panel false')).toBeInTheDocument();
  });
});

describe('writing', () => {
  const openNew = async () => {
    render(<Articles />);
    await card('All cities post');
    fireEvent.click(button(/New post/));
    return screen.getByRole('dialog');
  };

  it('publishes with what was written; an end day is sent only for an offer', async () => {
    mockCity.selectedCity = { id: 'c1', name: 'Gujrat' };
    mockCity.selectedCityId = 'c1';
    await openNew();
    expect(button('Publish')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'آزمائش' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'متن' } });
    fireEvent.change(screen.getByLabelText('Last day of the offer'), { target: { value: '2027-01-10' } });
    fireEvent.change(screen.getByLabelText('What is it?'), { target: { value: 'blog' } });
    expect(screen.queryByLabelText('Last day of the offer')).toBeNull();
    fireEvent.change(screen.getByLabelText('Show in'), { target: { value: '' } });
    fireEvent.click(button('Publish'));
    await waitFor(() => expect(svc.create).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'blog', language: 'ur', title: 'آزمائش', body: 'متن', offerEndsOn: '', status: 'published', cityId: '',
    })));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('Published');
  });

  it('a city admin is not offered another city and sends none', async () => {
    mockAuth.user = { role: 'admin', permissions: ['content.view', 'content.manage'] };
    mockCity.selectedCity = { id: 'c1', name: 'Gujrat' };
    await openNew();
    expect(screen.queryByLabelText('Show in')).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'T' } });
    fireEvent.click(button('Save as draft'));
    await waitFor(() => expect(svc.create).toHaveBeenCalled());
    expect(svc.create.mock.calls[0][0]).not.toHaveProperty('cityId');
  });

  it('a refused save keeps the form and the text', async () => {
    svc.create.mockRejectedValueOnce(new Error('400'));
    await openNew();
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'T' } });
    fireEvent.click(button('Save as draft'));
    await waitFor(() => expect(svc.create).toHaveBeenCalled());
    await waitFor(() => expect(button('Save as draft')).toBeEnabled());
    expect(screen.getByLabelText(/^Title/)).toHaveValue('T');
  });

  it('closing with unsaved text asks first; without changes it does not', async () => {
    await openNew();
    fireEvent.click(button('Cancel'));
    expect(window.confirm).not.toHaveBeenCalled();
    fireEvent.click(button(/New post/));
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'T' } });
    (window.confirm as jest.Mock).mockReturnValueOnce(false);
    fireEvent.click(button('Cancel'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(button('Cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('editing sends the version that was opened, and a failed load shows no form', async () => {
    svc.get.mockRejectedValueOnce(new Error('down'));
    render(<Articles />);
    fireEvent.click(within(await card('آزمائشی پیشکش')).getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    const text = await screen.findByLabelText('Text');
    expect(text).toHaveValue('پرانا متن');
    expect(screen.getByLabelText(/^Web address/)).toBeDisabled();
    fireEvent.change(text, { target: { value: 'نیا متن' } });
    fireEvent.click(button('Save changes'));
    await waitFor(() => expect(svc.update).toHaveBeenCalledWith('a1', expect.objectContaining({
      body: 'نیا متن', status: 'published', expectedUpdatedAt: '2026-12-20T05:00:00.123Z',
    })));
  });

  it('the toolbar writes the marks, refuses a dangerous link, and the preview shows the result', async () => {
    await openNew();
    const text = screen.getByLabelText('Text') as HTMLTextAreaElement;
    fireEvent.change(text, { target: { value: 'sale' } });
    text.setSelectionRange(0, 4);
    fireEvent.click(button('Bold'));
    expect(text).toHaveValue('**sale**');
    const prompt = jest.spyOn(window, 'prompt').mockReturnValueOnce('javascript:alert(1)');
    fireEvent.click(button('Link'));
    expect(toast.error).toHaveBeenCalled();
    expect(text).toHaveValue('**sale**');
    prompt.mockReturnValueOnce('example.com/x');
    fireEvent.click(button('Link'));
    expect(text.value).toContain('](https://example.com/x)');
    fireEvent.click(button('Preview'));
    expect(within(screen.getByTestId('article-preview')).getByText('sale').tagName).toBe('STRONG');
  });

  it('a picture is uploaded and put in the text; a wrong file is refused here', async () => {
    svc.uploadImage.mockResolvedValue('https://store.test/uploads/articles/x.jpg');
    await openNew();
    const input = screen.getByLabelText('Picture for the text');
    fireEvent.change(input, { target: { files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] } });
    expect(svc.uploadImage).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { files: [new File(['x'], 'x.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(screen.getByLabelText('Text')).toHaveValue('![](https://store.test/uploads/articles/x.jpg)\n'));
  });
});

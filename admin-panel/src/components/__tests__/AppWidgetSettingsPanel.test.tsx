// The app widget per city. The form must never show or save one city's text
// under another, or a form that was not loaded.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppWidgetSettingsPanel } from '@/components/settings/AppWidgetSettingsPanel';
import { appWidgetService } from '@/services/appWidget.service';
import { articleService } from '@/services/article.service';

const mockCity = { selectedCityId: 'c1' };
jest.mock('@/context/CityContext', () => ({ useCityContext: () => mockCity }));
jest.mock('react-hot-toast', () => {
  const t = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() });
  return { __esModule: true, default: t };
});
jest.mock('@/services/appWidget.service', () => ({ appWidgetService: { get: jest.fn(), update: jest.fn(), reset: jest.fn() } }));
jest.mock('@/services/article.service', () => ({ articleService: { list: jest.fn() } }));
const svc = appWidgetService as jest.Mocked<typeof appWidgetService>;

const base = {
  enabled: true, title: 'Fresh Bazar', message: 'City one', messageUr: '', buttonText: '', articleId: null, cityId: 'c1', cityName: 'Gujrat', hasOwn: true, article: null,
  live: { enabled: true, title: 'Fresh Bazar', message: 'City one', messageUr: '', buttonText: '', link: null },
};
const post = (id: string, extra = {}) => ({ id, cityId: 'c1', kind: 'offer', language: 'ur', title: `Post ${id}`, offerEnded: false, ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  mockCity.selectedCityId = 'c1';
  svc.get.mockResolvedValue(base as any);
  svc.update.mockImplementation(async (f) => ({ ...base, ...f }) as any);
  svc.reset.mockResolvedValue({ ...base, hasOwn: false, message: 'General' } as any);
  (articleService.list as jest.Mock).mockResolvedValue({ items: [post('p1'), post('gone', { offerEnded: true }), post('all', { cityId: null, language: 'en' })] });
  jest.spyOn(window, 'confirm').mockReturnValue(true);
});

it('choosing a post fills in its title and saves the link; an ended offer is not offered', async () => {
  render(<AppWidgetSettingsPanel canEdit />);
  const select = await screen.findByLabelText('Offer or information it opens');
  await screen.findByRole('option', { name: 'Offer: Post p1' });
  expect(screen.queryByRole('option', { name: /gone/ })).toBeNull();
  fireEvent.change(select, { target: { value: 'p1' } });
  expect(screen.getByLabelText('Line in Urdu')).toHaveValue('Post p1');
  expect(screen.getByTestId('widget-preview')).toHaveTextContent('تفصیل دیکھیں');
  fireEvent.click(screen.getByRole('button', { name: 'Save widget' }));
  await waitFor(() => expect(svc.update.mock.calls[0][0]).toEqual({ enabled: true, title: 'Fresh Bazar', message: '', messageUr: 'Post p1', buttonText: '', articleId: 'p1' }));
});

it('a failed load shows no form to save; trying again brings it', async () => {
  svc.get.mockRejectedValueOnce(new Error('down'));
  render(<AppWidgetSettingsPanel canEdit />);
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
  expect(screen.queryByRole('button', { name: 'Save widget' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByLabelText('Line in English / Roman Urdu')).toHaveValue('City one');
});

it('after the city changes the old city’s form is gone until the new one is here', async () => {
  const { rerender } = render(<AppWidgetSettingsPanel canEdit />);
  await screen.findByRole('button', { name: 'Save widget' });
  let give: (v: any) => void = () => undefined;
  svc.get.mockReturnValueOnce(new Promise((r) => { give = r; }));
  mockCity.selectedCityId = 'c2';
  rerender(<AppWidgetSettingsPanel canEdit />);
  expect(screen.queryByRole('button', { name: 'Save widget' })).toBeNull();
  give({ ...base, cityId: 'c2', cityName: 'Lahore', message: 'City two', hasOwn: false });
  expect(await screen.findByLabelText('Line in English / Roman Urdu')).toHaveValue('City two');
  expect(screen.getByText(/Lahore shows the general widget now/)).toBeInTheDocument();
});

it('says when the chosen post can no longer be opened, and can go back to the general widget', async () => {
  svc.get.mockResolvedValue({ ...base, articleId: 'old', article: { id: 'old', title: 'Old offer', live: false, kind: 'offer', slug: 'old', offerEndsOn: null } } as any);
  render(<AppWidgetSettingsPanel canEdit />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Old offer');
  fireEvent.click(screen.getByRole('button', { name: 'Use the general widget' }));
  await waitFor(() => expect(svc.reset).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByLabelText('Line in English / Roman Urdu')).toHaveValue('General'));
});

it('without the right to edit nothing can be changed', async () => {
  render(<AppWidgetSettingsPanel canEdit={false} />);
  expect(await screen.findByLabelText('Widget title')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save widget' })).toBeDisabled();
});

// Info & Blog in the app: list, one post, and every state a customer can meet.
import React from 'react';
import { Linking, Share } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderWithProviders } from '@/test-utils/renderWithProviders';
import { ArticlesScreen } from '@screens/info/ArticlesScreen';
import { ArticleScreen } from '@screens/info/ArticleScreen';
import { LatestArticles } from '@components/articles/LatestArticles';
import { articlesService } from '@services/articles.service';

const mockNav = { navigate: jest.fn(), push: jest.fn(), goBack: jest.fn(), canGoBack: () => true };
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNav,
  useRoute: () => ({ params: { slug: 'test-offer' } }),
}));
jest.mock('@/context/CityContext', () => ({ useCityContext: () => ({ selectedCityId: 'c1' }) }));
jest.mock('@/lib/tabBarMetrics', () => ({ useTabBarMetrics: () => ({ inset: 0 }) }));
jest.mock('@services/articles.service', () => ({ articlesService: { list: jest.fn(), get: jest.fn() } }));
const svc = articlesService as jest.Mocked<typeof articlesService>;

const card = {
  id: 'a1', kind: 'offer', language: 'ur', slug: 'test-offer', title: 'آزمائشی پیشکش', excerpt: 'خلاصہ', cover_url: null, city_name: 'Gujrat',
  published_at: '2026-12-20T05:00:00Z', updated_at: '2026-12-20T05:00:00Z', offer_ends_on: '2026-12-31', offer_ended: false,
} as const;
const full = { ...card, summary: '', body: '## سرخی\n\nپہلا **موٹا** لفظ\n\n- ایک\n- دو\n\n[پوری فہرست](/products) [دوسری](/blog/other-post)' };

beforeEach(() => jest.clearAllMocks());

describe('the list', () => {
  it('shows posts, opens one, and filters by kind', async () => {
    svc.list.mockResolvedValue({ items: [card as any], page: 1, totalPages: 1 });
    renderWithProviders(<ArticlesScreen />);
    fireEvent.press(await screen.findByLabelText('آزمائشی پیشکش'));
    expect(mockNav.navigate).toHaveBeenCalledWith('Article', { slug: 'test-offer' });
    expect(screen.getByText(/آخری دن: 31 دسمبر 2026/)).toBeTruthy();
    fireEvent.press(screen.getByText('Blog'));
    await waitFor(() => expect(svc.list).toHaveBeenLastCalledWith({ kind: 'blog', page: 1 }));
  });

  it('a failed load is not shown as "nothing here" and can be tried again', async () => {
    svc.list.mockRejectedValueOnce(new Error('offline'));
    renderWithProviders(<ArticlesScreen />);
    fireEvent.press(await screen.findByText('Try again'));
    svc.list.mockResolvedValue({ items: [], page: 1, totalPages: 1 });
    await waitFor(() => expect(svc.list).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Nothing here yet.')).toBeNull();
  });

  it('the home strip is absent until something is published', async () => {
    svc.list.mockResolvedValueOnce({ items: [], page: 1, totalPages: 1 });
    const { toJSON } = renderWithProviders(<LatestArticles onOpen={jest.fn()} onSeeAll={jest.fn()} />);
    await waitFor(() => expect(svc.list).toHaveBeenCalledWith({ limit: 5 }));
    expect(toJSON()).toBeNull();
  });

  it('the home strip opens a post', async () => {
    svc.list.mockResolvedValue({ items: [card as any], page: 1, totalPages: 1 });
    const onOpen = jest.fn();
    renderWithProviders(<LatestArticles onOpen={onOpen} onSeeAll={jest.fn()} />);
    fireEvent.press(await screen.findByLabelText('آزمائشی پیشکش'));
    expect(onOpen).toHaveBeenCalledWith('test-offer');
  });
});

describe('one post', () => {
  it('draws the text, opens links in the right place and shares the website address', async () => {
    svc.get.mockResolvedValue(full as any);
    const web = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    renderWithProviders(<ArticleScreen />);
    expect(await screen.findByText('سرخی')).toBeTruthy();
    expect(screen.getByText('موٹا')).toHaveStyle({ fontWeight: '700' });
    fireEvent.press(screen.getByText('پوری فہرست'));
    expect(web).toHaveBeenCalledWith('https://www.freshbazar.pk/products');
    fireEvent.press(screen.getByText('دوسری'));
    expect(mockNav.push).toHaveBeenCalledWith('Article', { slug: 'other-post' });
    fireEvent.press(screen.getByLabelText('Share'));
    expect(share).toHaveBeenCalledWith({ message: 'آزمائشی پیشکش\nhttps://www.freshbazar.pk/blog/test-offer' });
  });

  it('an ended offer says so', async () => {
    svc.get.mockResolvedValue({ ...full, offer_ended: true } as any);
    renderWithProviders(<ArticleScreen />);
    expect(await screen.findByText('یہ آفر ختم ہو چکی ہے۔')).toBeTruthy();
  });

  it('a post that was taken down says so and leads to the list; no internet offers another try', async () => {
    svc.get.mockResolvedValueOnce(null);
    const first = renderWithProviders(<ArticleScreen />);
    fireEvent.press(await screen.findByText('See all posts'));
    expect(mockNav.navigate).toHaveBeenCalledWith('Articles');
    first.unmount();
    svc.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(full as any);
    renderWithProviders(<ArticleScreen />);
    fireEvent.press(await screen.findByText('Try again'));
    expect(await screen.findByText('سرخی')).toBeTruthy();
  });
});

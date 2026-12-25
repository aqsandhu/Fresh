import type { Metadata } from 'next'
import HeroSection from '@/components/sections/HeroSection'
import CategoriesSection from '@/components/sections/CategoriesSection'
import FeaturedProductsSection from '@/components/sections/FeaturedProductsSection'
import DeliveryInfoSection from '@/components/sections/DeliveryInfoSection'
import LatestArticlesSection from '@/components/articles/LatestArticlesSection'
import AppDownloadSection from '@/components/sections/AppDownloadSection'
import { shareMetadata } from '@/lib/pageMetadata'
import { readHomeCatalog } from '@/lib/seo/serverCatalog'
import { readArticles } from '@/lib/seo/serverArticles'

// Must match FEATURED_BATCH in FeaturedProductsSection (the browser's first request).
const FEATURED_FIRST_BATCH = 20
const HOME_ARTICLES = 3

const HOME_TITLE = 'Fresh Bazar | Fresh Sabzi Fruit'
const HOME_DESCRIPTION =
  'Get farm-fresh vegetables, fruits, dry fruits, and chicken delivered to your doorstep. Free delivery on Rs. 500+ vegetables/fruits.'

export const metadata: Metadata = {
  // `absolute` overrides the root layout's title.template entirely, so the
  // homepage <title> is EXACTLY this string — the "%s | Fresh Bazar" template
  // is NOT appended (which is why there's no double "Fresh Bazar"). Other
  // pages still use the template normally.
  title: { absolute: HOME_TITLE },
  description: HOME_DESCRIPTION,
  alternates: { canonical: '/' },
  ...shareMetadata(HOME_TITLE, HOME_DESCRIPTION, { path: '/' }),
}

// The first featured batch and the categories are read on the server (default
// city, refreshed every few minutes), so the home page's HTML already holds
// real product and category links — for search engines, for link previews and
// for a faster first paint. The browser then loads the customer's own city.
export default async function HomePage() {
  const [home, articles] = await Promise.all([readHomeCatalog(FEATURED_FIRST_BATCH), readArticles(HOME_ARTICLES)])
  const featuredRows = Array.isArray(home.featured.data) ? home.featured.data : []
  return (
    <div className="animate-fade-in">
      {/* Instructions show via the global InstructionsPopup (lightbulb icon).
          Products lead the page; the category wall and hero band follow.
          (Categories also live in the left swipe rail for quick access.) */}
      <FeaturedProductsSection
        server={home.featured.state === 'ok' ? { cityId: home.cityId, products: featuredRows, meta: home.featured.meta } : null}
      />
      <CategoriesSection server={{ cityId: home.cityId, categories: home.categories }} />
      <HeroSection />
      <DeliveryInfoSection />
      <LatestArticlesSection server={articles} />
      <AppDownloadSection />
    </div>
  )
}

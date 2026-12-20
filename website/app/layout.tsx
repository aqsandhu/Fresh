import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'
import ConditionalHeader from '@/components/layout/ConditionalHeader'
import ConditionalFooter from '@/components/layout/ConditionalFooter'
import ConditionalMobileNav from '@/components/layout/ConditionalMobileNav'
import { Toaster } from 'react-hot-toast'
import AppProviders from '@/components/providers/AppProviders'
import BrandFavicon from '@/components/BrandFavicon'
import ErrorBoundary from '@/components/providers/ErrorBoundary'
import SentryInit from '@/components/providers/SentryInit'
import TodaysBasketModal from '@/components/basket/TodaysBasketModal'
import AiChatWidget from '@/components/ai/AiChatWidget'
import MarketingTracker from '@/components/marketing/MarketingTracker'
import CategoriesDrawer from '@/components/layout/CategoriesDrawer'
import UtilityDrawer from '@/components/layout/UtilityDrawer'
import DrawerAutoPeek from '@/components/layout/DrawerAutoPeek'
import InstructionsPopup from '@/components/guidance/InstructionsPopup'
import JsonLd from '@/components/seo/JsonLd'
import CityGate from '@/components/city/CityGate'
import ChromeGate from '@/components/city/ChromeGate'
import HeaderPlaceholder from '@/components/layout/HeaderPlaceholder'
import { readCities } from '@/lib/seo/serverCatalog'
import { organizationLd, websiteLd } from '@/lib/seo/structuredData'
import { DEFAULT_OG_IMAGE, SITE_URL } from '@/lib/siteUrl'

const inter = Inter({ subsets: ['latin'] })

// The Google-search favicon is generated as a real, square, same-origin PNG by
// app/icon.tsx (+ app/apple-icon.tsx); Next injects their <link rel="icon"> into
// the server HTML <head>, which is what crawlers read. We deliberately do NOT
// set `icons` here — that would double up and re-introduce the cross-origin,
// non-square Supabase image Google was refusing to show.
export function generateMetadata(): Metadata {
  // Search Console / Bing Webmaster ownership tags. Set the env vars in Vercel
  // (the value is the code from the "HTML tag" verification method); nothing is
  // printed when they are empty.
  const google = process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION?.trim()
  const bing = process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION?.trim()

  return {
    // Base used to turn relative OG/Twitter image paths and canonical URLs into
    // absolute ones. It is the www address on purpose — see lib/siteUrl.ts.
    metadataBase: new URL(SITE_URL),
    applicationName: 'Fresh Bazar',
    title: {
      default: 'Fresh Bazar Pakistan - Fresh Groceries Delivered',
      template: '%s | Fresh Bazar',
    },
    description: 'Your trusted partner for fresh groceries delivery in Pakistan. Fresh vegetables, fruits, dry fruits, and chicken delivered to your doorstep.',
    keywords: [
      'fresh bazar', 'online sabzi', 'sabzi delivery', 'fresh vegetables', 'fresh fruit', 'fruit delivery',
      'grocery delivery', 'online grocery Pakistan', 'dry fruits', 'chicken delivery', 'atta chakki',
      'سبزی', 'فروٹ', 'فریش بازار',
    ],
    authors: [{ name: 'Fresh Bazar' }],
    creator: 'Fresh Bazar',
    publisher: 'Fresh Bazar',
    category: 'shopping',
    // No canonical / og:url here on purpose: metadata set in the root layout is
    // inherited by every page, and a page that did not set its own would then
    // claim to be a copy of the home page. Each public page sets its own.
    openGraph: {
      type: 'website',
      locale: 'en_PK',
      siteName: 'Fresh Bazar Pakistan',
      title: 'Fresh Bazar Pakistan - Fresh Groceries Delivered',
      description: 'Your trusted partner for fresh groceries delivery in Pakistan.',
      images: [DEFAULT_OG_IMAGE],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'Fresh Bazar Pakistan - Fresh Groceries Delivered',
      description: 'Your trusted partner for fresh groceries delivery in Pakistan.',
      images: [DEFAULT_OG_IMAGE.url],
    },
    robots: {
      index: true,
      follow: true,
      // Let Google show the full product picture and a full-length snippet.
      googleBot: { index: true, follow: true, 'max-image-preview': 'large', 'max-snippet': -1, 'max-video-preview': -1 },
    },
    formatDetection: { telephone: false },
    ...(google || bing
      ? { verification: { ...(google ? { google } : {}), ...(bing ? { other: { 'msvalidate.01': bing } } : {}) } }
      : {}),
  }
}

export const viewport: Viewport = {
  themeColor: '#15803d',
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // The served cities, read once on the server (cached a few minutes). With
  // them the shop pages are sent as real HTML for the default city instead of
  // a spinner, and the browser knows the city without waiting for a request.
  // [] when the API cannot be reached — the site then behaves as it always did.
  const cities = await readCities()
  return (
    <html lang="en">
      <body className={inter.className}>
        {/* Who we are + the site search box, for search engines (server HTML). */}
        <JsonLd data={[organizationLd(), websiteLd()]} />
        <ErrorBoundary>
          <AppProviders initialCities={cities}>
            <ChromeGate>
              <SentryInit />
              <BrandFavicon />
            </ChromeGate>
            <div className="min-h-screen flex flex-col">
              <ChromeGate placeholder={<HeaderPlaceholder />}>
                <ConditionalHeader />
              </ChromeGate>
              <main className="flex-1">
                <CityGate>{children}</CityGate>
              </main>
              <ChromeGate>
                <ConditionalFooter />
                <ConditionalMobileNav />
              </ChromeGate>
            </div>
            <ChromeGate>
            <TodaysBasketModal />
            <AiChatWidget />
            <CategoriesDrawer />
            <UtilityDrawer />
            <DrawerAutoPeek />
            <InstructionsPopup />
            <MarketingTracker />
            <Toaster
              position="top-center"
              toastOptions={{
                duration: 3000,
                style: {
                  background: '#363636',
                  color: '#fff',
                },
                success: {
                  duration: 3000,
                  iconTheme: {
                    primary: '#22c55e',
                    secondary: '#fff',
                  },
                },
                error: {
                  duration: 4000,
                  iconTheme: {
                    primary: '#ef4444',
                    secondary: '#fff',
                  },
                },
              }}
            />
            </ChromeGate>
          </AppProviders>
        </ErrorBoundary>
      </body>
    </html>
  )
}

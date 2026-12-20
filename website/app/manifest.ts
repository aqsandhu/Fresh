import type { MetadataRoute } from 'next'

// Web app manifest: the name, colours and icon a phone uses when the site is
// added to the home screen, and what search engines read as the site's
// application name. Served at /manifest.webmanifest and linked from every page.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Fresh Bazar — Fresh Sabzi, Fruit & Grocery Delivery',
    short_name: 'Fresh Bazar',
    description:
      'Fresh vegetables, fruits, dry fruits, chicken and atta chakki delivered to your door. Cash on delivery.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#15803d',
    lang: 'en-PK',
    categories: ['shopping', 'food'],
    icons: [
      { src: '/icon', sizes: '96x96', type: 'image/png' },
      { src: '/apple-icon', sizes: '180x180', type: 'image/png' },
    ],
  }
}

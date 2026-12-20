import { ImageResponse } from 'next/og'

// The picture WhatsApp / Facebook / X / Google show when a Fresh Bazar link is
// shared. The pages used to point at /og-image.jpg, a file that never existed
// (404), so every shared link appeared without a picture.
//
// Drawn in code (same technique as app/icon.tsx) so no binary file has to be
// kept in the repo and it can never go missing again.
export const runtime = 'edge'
export const alt = 'Fresh Bazar — fresh sabzi, fruit and groceries delivered to your door'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '64px 72px',
          background: 'linear-gradient(135deg, #14532d 0%, #15803d 55%, #16a34a 100%)',
          color: '#ffffff',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 96,
              height: 96,
              borderRadius: 24,
              background: '#ffffff',
              color: '#15803d',
              fontSize: 48,
              fontWeight: 800,
            }}
          >
            FB
          </div>
          <div style={{ display: 'flex', marginLeft: 28, fontSize: 44, fontWeight: 700 }}>Fresh Bazar</div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', fontSize: 76, fontWeight: 800, lineHeight: 1.1 }}>
            Fresh sabzi, fruit &amp; groceries
          </div>
          <div style={{ display: 'flex', fontSize: 76, fontWeight: 800, lineHeight: 1.1, color: '#fde68a' }}>
            delivered to your door
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 32 }}>
          <div style={{ display: 'flex' }}>Vegetables · Fruits · Dry fruit · Chicken · Atta chakki</div>
          <div
            style={{
              display: 'flex',
              padding: '12px 28px',
              borderRadius: 999,
              background: '#ffffff',
              color: '#14532d',
              fontWeight: 700,
            }}
          >
            freshbazar.pk
          </div>
        </div>
      </div>
    ),
    size
  )
}

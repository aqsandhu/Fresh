// The page gate (Dec 2026). The shop window (home, products, product,
// category) is sent as real HTML by the server — before, the server's HTML for
// EVERY page was one spinner, so a search engine's first read of the site was
// empty. Personal pages still wait for the customer's city, as they always did.
import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
// The gate draws the same thing on the server and in the browser's first
// paint (the real server HTML is checked on the built site with curl).

let mockPath = '/'
const mockReplace = jest.fn()
jest.mock('next/navigation', () => ({ usePathname: () => mockPath, useRouter: () => ({ replace: mockReplace }) }))

type Status = { selectedCityId: string | null; isReady: boolean; serverCity: { id: string; name: string } | null }
let mockStatus: Status
jest.mock('@/context/CityContext', () => ({ useCityStatus: () => mockStatus }))

import CityGate, { isServerRenderedPath } from '@/components/city/CityGate'
import ChromeGate from '@/components/city/ChromeGate'

const GUJRAT = { id: 'grt', name: 'Gujrat' }

beforeEach(() => {
  mockPath = '/'
  mockReplace.mockReset()
  mockStatus = { selectedCityId: null, isReady: false, serverCity: GUJRAT }
})

describe('which pages the server draws', () => {
  it('the shop window and the info / blog pages only', () => {
    for (const p of ['/', '/products', '/product/aloo', '/category/sabzi', '/blog', '/blog/palak']) expect(isServerRenderedPath(p)).toBe(true)
    for (const p of ['/cart', '/checkout', '/orders', '/profile', '/login', '/restaurant/shop', '/productsX']) expect(isServerRenderedPath(p)).toBe(false)
  })
})

describe('what the server (and the first paint) draws', () => {
  it('a shop page carries its content — not a spinner', () => {
    mockPath = '/product/aloo'
    const { container } = render(<CityGate><h1>Aloo</h1></CityGate>)
    expect(screen.getByText('Aloo')).toBeInTheDocument()
    expect(container.querySelector('.animate-spin')).toBeNull()
  })

  it('a personal page is not drawn on the server', () => {
    mockPath = '/orders'
    const { container } = render(<CityGate><h1>My orders</h1></CityGate>)
    expect(screen.queryByText('My orders')).toBeNull()
    expect(container.querySelector('.animate-spin')).not.toBeNull()
  })

  it('when the server could not read the cities, a shop page waits like before', () => {
    mockStatus.serverCity = null
    render(<CityGate><h1>Aloo</h1></CityGate>)
    expect(screen.queryByText('Aloo')).toBeNull()
  })

  it('the header / footer are never in server HTML; the placeholder holds the header place', () => {
    render(<ChromeGate placeholder={<div>placeholder</div>}><nav>cart 3</nav></ChromeGate>)
    expect(screen.getByText('placeholder')).toBeInTheDocument()
    expect(screen.queryByText('cart 3')).toBeNull()
  })
})

describe('in the browser', () => {
  it('a shop page stays on screen while the city settles — no spinner in between', () => {
    const view = render(<CityGate><h1>Home</h1></CityGate>)
    expect(screen.getByText('Home')).toBeInTheDocument()
    mockStatus = { ...mockStatus, isReady: true, selectedCityId: 'grt' }
    view.rerender(<CityGate><h1>Home</h1></CityGate>)
    expect(screen.getByText('Home')).toBeInTheDocument()
    expect(view.container.querySelector('.animate-spin')).toBeNull()
    expect(mockReplace).not.toHaveBeenCalled()
  })

  it('a personal page: spinner until the city is known, then the page', () => {
    mockPath = '/orders'
    const view = render(<CityGate><h1>My orders</h1></CityGate>)
    expect(screen.queryByText('My orders')).toBeNull()
    mockStatus = { ...mockStatus, isReady: true, selectedCityId: 'grt' }
    view.rerender(<CityGate><h1>My orders</h1></CityGate>)
    expect(screen.getByText('My orders')).toBeInTheDocument()
  })

  it('no city at all (the list could not be loaded) → the city picker', async () => {
    mockPath = '/cart'
    mockStatus = { selectedCityId: null, isReady: true, serverCity: null }
    render(<CityGate><h1>Cart</h1></CityGate>)
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/select-city'))
    expect(screen.queryByText('Cart')).toBeNull()
  })

  it('sign-in pages open without a city', () => {
    mockPath = '/login'
    mockStatus = { selectedCityId: null, isReady: true, serverCity: null }
    render(<><CityGate><h1>Login</h1></CityGate><ChromeGate><nav>header</nav></ChromeGate></>)
    expect(screen.getByText('Login')).toBeInTheDocument()
    expect(screen.getByText('header')).toBeInTheDocument()
    expect(mockReplace).not.toHaveBeenCalled()
  })

  it('the header appears once the city is known — not before, and not when there is no city', () => {
    const view = render(<ChromeGate placeholder={<div>placeholder</div>}><nav>header</nav></ChromeGate>)
    expect(screen.getByText('placeholder')).toBeInTheDocument()
    mockStatus = { ...mockStatus, isReady: true, selectedCityId: 'grt' }
    view.rerender(<ChromeGate placeholder={<div>placeholder</div>}><nav>header</nav></ChromeGate>)
    expect(screen.getByText('header')).toBeInTheDocument()
    mockPath = '/cart'
    mockStatus = { ...mockStatus, selectedCityId: null }
    view.rerender(<ChromeGate placeholder={<div>placeholder</div>}><nav>header</nav></ChromeGate>)
    expect(screen.queryByText('header')).toBeNull()
  })
})

// The cart lists animate with `layout` (remaining lines slide up when one is
// removed). The site-wide engine is the light domAnimation, which has no
// layout animations, so the carts wrap their list in LayoutMotion (domMax).
import React from 'react'
import { render, screen } from '@testing-library/react'
import { LazyMotion, domAnimation, m } from 'framer-motion'
import LayoutMotion from '@/components/ui/LayoutMotion'

describe('LayoutMotion', () => {
  it('renders `layout` elements inside the strict site-wide engine', () => {
    render(
      <LazyMotion features={domAnimation} strict>
        <LayoutMotion>
          <m.div layout data-testid="line">Tomato</m.div>
        </LayoutMotion>
      </LazyMotion>
    )
    expect(screen.getByTestId('line')).toHaveTextContent('Tomato')
  })
})

// Point 5 and 6 of the owner's list on the website: the order-placed buttons
// lead somewhere, and a phone can take the door picture with its camera.
import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

const mockPush = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }))
jest.mock('framer-motion', () => ({ m: { div: ({ children, className }: any) => <div className={className}>{children}</div> } }))
jest.mock('@/components/checkout/DoorPhotoCropModal', () => ({
  __esModule: true,
  default: ({ open, file, onConfirm }: any) => (open ? <button onClick={() => onConfirm(file)}>use photo</button> : null),
}))

import OrderPlacedDialog from '@/components/checkout/OrderPlacedDialog'
import DoorPhotoField from '@/components/checkout/DoorPhotoField'

beforeAll(() => {
  URL.createObjectURL = jest.fn(() => 'blob:x')
  URL.revokeObjectURL = jest.fn()
})

it('order placed: "View Order" opens that order, "Continue Shopping" the shop; one under the other', () => {
  render(<OrderPlacedDialog placedOrder={{ id: 'o1', order_number: 'FB-1', total_amount: 500 } as any} successRef={{ current: null }} />)
  fireEvent.click(screen.getByRole('button', { name: /View Order/ }))
  expect(mockPush).toHaveBeenLastCalledWith('/track/o1')
  fireEvent.click(screen.getByRole('button', { name: /Continue Shopping/ }))
  expect(mockPush).toHaveBeenLastCalledWith('/products')
  expect(screen.getByRole('button', { name: /View Order/ }).parentElement).toHaveClass('flex-col')
  expect(screen.getByRole('button', { name: /View Order/ }).parentElement?.className).not.toMatch(/flex-row/)
})

it('door picture: "Take photo" asks the phone for its back camera; "Gallery" does not', () => {
  const onChange = jest.fn()
  const { container } = render(<DoorPhotoField value={null} onChange={onChange} />)
  const [gallery, camera] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type=file]'))
  expect(camera).toHaveAttribute('capture', 'environment')
  expect(gallery).not.toHaveAttribute('capture')
  const opened = jest.spyOn(camera, 'click').mockImplementation(() => undefined)
  fireEvent.click(screen.getByRole('button', { name: 'Take photo' }))
  expect(opened).toHaveBeenCalled()
  const photo = new File(['x'], 'door.jpg', { type: 'image/jpeg' })
  fireEvent.change(camera, { target: { files: [photo] } })
  fireEvent.click(screen.getByRole('button', { name: 'use photo' }))
  expect(onChange).toHaveBeenCalledWith(photo)
})

// An Atta Chakki request on a weak signal: one press = one wheat pickup.
import { placeAttaRequest } from '@/lib/placeOrder'

jest.mock('@/lib/api', () => ({ __esModule: true, default: {}, attaChakkiApi: { createRequest: jest.fn(), getCheckoutRequest: jest.fn() } }))
const { attaChakkiApi: atta } = jest.requireMock('@/lib/api')
const data = { address_id: 'a1', wheat_quantity_kg: 20 }
const never = async () => false

it('is sent once, with its own id', async () => {
  atta.createRequest.mockResolvedValue({ data: { id: 'r1', request_number: 'ATTA-1' } })
  await expect(placeAttaRequest(data, never)).resolves.toMatchObject({ outcome: 'placed', order: { id: 'r1', order_number: 'ATTA-1' } })
  expect(atta.createRequest).toHaveBeenCalledWith({ ...data, checkout_id: expect.any(String), content_tag: expect.any(String) })
})

it('the answer is lost → the request is found, not sent again', async () => {
  let tag = ''
  atta.createRequest.mockImplementation(async (b: { content_tag: string }) => { tag = b.content_tag; throw new Error('Network Error') })
  atta.getCheckoutRequest.mockImplementation(async () => ({ order: { id: 'r1', status: 'pending_pickup' }, content_tag: tag }))
  await expect(placeAttaRequest(data, never)).resolves.toMatchObject({ outcome: 'repeat', order: { id: 'r1' } })
  expect(atta.createRequest).toHaveBeenCalledTimes(1)
})

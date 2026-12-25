'use client'

// An earlier press of "Place Order" did go through although its answer never
// arrived, and the cart is different now: the customer decides, we never guess.
import { useCallback, useState } from 'react'
import type { CheckoutOrder } from '@freshbazar/shared-types'
import Button from '@/components/ui/Button'
import { useDialog } from '@/lib/useDialog'
import { formatPriceShort } from '@/lib/utils'

type Question = { order: CheckoutOrder; answer: (another: boolean) => void }

/** `confirmAnother` for placeOrderOnce, and the dialog to render. */
export function usePreviousOrderDialog() {
  const [question, setQuestion] = useState<Question | null>(null)
  const confirmAnother = useCallback(
    (order: CheckoutOrder) =>
      new Promise<boolean>((resolve) => {
        setQuestion({
          order,
          answer: (another) => {
            setQuestion(null)
            resolve(another)
          },
        })
      }),
    []
  )
  const ref = useDialog<HTMLDivElement>(!!question, () => question?.answer(false))
  const total = Number(question?.order.total_amount)

  const dialog = question ? (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 px-4">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="previous-order-title"
        className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 sm:p-8 text-center"
      >
        <h2 id="previous-order-title" className="text-xl font-bold text-gray-900 mb-2">
          Your earlier order was already placed
        </h2>
        <p className="text-sm text-gray-600">
          Order #<span className="font-semibold">{question.order.order_number}</span>
          {Number.isFinite(total) && <> ({formatPriceShort(total)})</>} went through. Do you want to place this order as well?
        </p>
        <div className="flex flex-col sm:flex-row gap-3 mt-6">
          <Button variant="outline" fullWidth onClick={() => question.answer(true)}>
            Place This Too
          </Button>
          <Button fullWidth onClick={() => question.answer(false)}>
            See That Order
          </Button>
        </div>
      </div>
    </div>
  ) : null

  return { confirmAnother, dialog }
}

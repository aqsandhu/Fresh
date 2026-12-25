import Image from 'next/image'
import { formatPriceShort, formatProductUnitSuffix } from '@/lib/utils'
import { resolveLineUnitPrice, unitPriceCaption, unitLabelShort } from '@/lib/unitPricing'
import type { useCartStore } from '@/store/cartStore'

type CartItems = ReturnType<typeof useCartStore.getState>['items']

/** The lines of the order summary. */
export function CheckoutItems({ items }: { items: CartItems }) {
  return (
    <div className="space-y-3 mb-6 max-h-48 overflow-y-auto">
      {items.map((item) => {
        const unit = item.unit || 'full'
        const unitSuffix = unitLabelShort(unit)
        const linePrice = resolveLineUnitPrice(item)
        const caption = unitPriceCaption(unit)
        return (
          <div
            key={`${item.product.id}::${unit}::${item.quality ?? 'A'}`}
            className="flex items-center gap-3"
          >
            <div className="relative w-12 h-12 bg-gray-100 rounded-lg overflow-hidden flex-shrink-0">
              <Image
                src={item.product.image || item.product.image_url || '/placeholder-product.svg'}
                alt={item.product.name}
                fill
                className="object-cover"
              />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">
                {item.product.name}
                {unitSuffix && (
                  <span className="ml-1 text-[11px] text-primary-700 font-semibold">
                    ({unitSuffix})
                  </span>
                )}
              </p>
              <p className="text-xs text-gray-500 inline-flex items-baseline gap-1 flex-wrap">
                {item.quantity} x {formatPriceShort(linePrice)}
                {unit === 'full' ? (
                  <span className="text-[10px] text-gray-500">
                    {formatProductUnitSuffix(item.product.unit)}
                  </span>
                ) : (
                  caption && (
                    <span className="text-[10px] text-primary-700 font-medium">
                      {caption}
                    </span>
                  )
                )}
              </p>
            </div>
            <p className="text-sm font-medium">
              {formatPriceShort(linePrice * item.quantity)}
            </p>
          </div>
        )
      })}
    </div>
  )
}

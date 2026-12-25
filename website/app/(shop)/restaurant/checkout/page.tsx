'use client'

import { asCaughtError } from '@/lib/caughtError';
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { MapPin, CreditCard, Receipt, Loader2, ShoppingCart, UtensilsCrossed, Clock, Zap, Camera, X, Check } from 'lucide-react'
import toast from 'react-hot-toast'
import Button from '@/components/ui/Button'
import { formatPriceShort } from '@/lib/utils'
import { getRestaurantInfo, type RestaurantInfo } from '@/lib/restaurantSession'
import { restaurantShopApi, type RestaurantSlot } from '@/lib/restaurantApi'
import { useRestaurantCartStore } from '@/store/restaurantCartStore'
import { getSlotAvailability } from '@/lib/timeSlots'
import { DEFAULT_MAP_LAT, DEFAULT_MAP_LNG } from '@/lib/googleMaps'
import { REQUIRED_LOCATION_ACCURACY_M, getAccuratePosition } from '@/lib/geolocation'
import GoogleMapPicker from '@/components/checkout/GoogleMapPicker'
import { pktDateString, pktWallClock } from '@/lib/businessDate'
import { placeOrderOnce } from '@freshbazar/shared-types'
import { browserCheckoutStorage, checkoutLines } from '@/lib/placeOrder'
import { usePreviousOrderDialog } from '@/components/checkout/PreviousOrderDialog'

// Pakistan date, not the browser's own time zone (I10) — same as the
// customer checkout (C7).
const localDateStr = (day: 'today' | 'tomorrow'): string => pktDateString(day)

function unitShort(unit: string): string {
  if (unit === 'half_kg') return '½ kg'
  if (unit === 'quarter_kg') return '¼ kg'
  if (unit === 'half_dozen') return '½ dozen'
  return String(unit)
}

function fmtTime(t?: string): string {
  if (!t) return ''
  const [h, m] = String(t).split(':')
  let hh = parseInt(h, 10)
  const ampm = hh >= 12 ? 'PM' : 'AM'
  hh = hh % 12 || 12
  return `${hh}:${m || '00'} ${ampm}`
}

export default function RestaurantCheckoutPage() {
  const router = useRouter()
  const [info, setInfo] = useState<RestaurantInfo | null>(null)
  const [ready, setReady] = useState(false)
  const [notes, setNotes] = useState('')
  const [placing, setPlacing] = useState(false)
  const previousOrder = usePreviousOrderDialog()

  // Delivery config + slots.
  const [delivery, setDelivery] = useState({ base_charge: 100, free_delivery_threshold: 2000, urgent_charge: 0, urgent_eta: '', slot_cutoff_percent: 60 })
  const [slots, setSlots] = useState<RestaurantSlot[]>([])
  const [timeSlotId, setTimeSlotId] = useState('')
  const [selectedDay, setSelectedDay] = useState<'today' | 'tomorrow'>('today')
  const [urgent, setUrgent] = useState(false)

  // Editable profile.
  const [address, setAddress] = useState('')
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null)
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null)
  const [showMapPicker, setShowMapPicker] = useState(false)
  const [isLocating, setIsLocating] = useState(false)
  const [gpsStatus, setGpsStatus] = useState<string | null>(null)
  const gpsAbortRef = useRef<AbortController | null>(null)
  const [frontImageUrl, setFrontImageUrl] = useState<string | null>(null)
  const [uploadingImg, setUploadingImg] = useState(false)

  // Stop an in-flight GPS search when the page unmounts.
  useEffect(() => () => gpsAbortRef.current?.abort(), [])

  const { items, getSubtotal, clearCart } = useRestaurantCartStore()
  const subtotal = getSubtotal()

  useEffect(() => {
    const i = getRestaurantInfo()
    if (!i) {
      router.replace('/restaurant/login')
      return
    }
    setInfo(i)
    setAddress(i.address || '')
    setReady(true)
    ;(async () => {
      try {
        const [d, me] = await Promise.all([
          restaurantShopApi.getDelivery(),
          restaurantShopApi.getMe().catch(() => null),
        ])
        setDelivery(d)
        if (me) {
          if (me.address) setAddress((prev) => prev || me.address)
          if (me.latitude != null && me.longitude != null) setCoords({ lat: Number(me.latitude), lng: Number(me.longitude) })
          if (me.front_image_url) setFrontImageUrl(me.front_image_url)
        }
      } catch {
        /* keep defaults */
      }
    })()
  }, [router])

  // (Re)load slots whenever the day changes; reset the picked slot.
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    setTimeSlotId('')
    restaurantShopApi
      .getTimeSlots(localDateStr(selectedDay))
      .then((s) => { if (!cancelled) setSlots(s || []) })
      .catch(() => { if (!cancelled) setSlots([]) })
    return () => { cancelled = true }
  }, [ready, selectedDay])

  const urgentEnabled = delivery.urgent_charge > 0

  const deliveryCharge = useMemo(() => {
    if (urgent) return urgentEnabled ? delivery.urgent_charge : 0
    if (!timeSlotId) return subtotal >= delivery.free_delivery_threshold ? 0 : delivery.base_charge
    const slot = slots.find((s) => s.id === timeSlotId)
    if (slot?.is_free_delivery_slot) return 0
    return subtotal >= delivery.free_delivery_threshold ? 0 : delivery.base_charge
  }, [urgent, urgentEnabled, delivery, timeSlotId, slots, subtotal])

  const total = Math.round((subtotal + deliveryCharge + Number.EPSILON) * 100) / 100

  const pinLocation = async () => {
    // Second tap while searching = stop the search.
    if (isLocating) {
      gpsAbortRef.current?.abort()
      return
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('GPS is not supported on this device')
      toast.error('Location not supported on this device')
      return
    }

    const controller = new AbortController()
    gpsAbortRef.current = controller

    setShowMapPicker(true)
    setIsLocating(true)
    setLocationAccuracy(null)
    setGpsStatus('Finding location...')
    toast.loading(`Locking GPS (+/-${REQUIRED_LOCATION_ACCURACY_M}m)...`, { id: 'restaurant-gps' })

    const result = await getAccuratePosition({
      signal: controller.signal,
      onProgress: (best) => {
        setCoords({ lat: best.lat, lng: best.lng })
        setGpsStatus(
          `Searching... best +/-${Math.round(best.accuracy)}m, need +/-${REQUIRED_LOCATION_ACCURACY_M}m — still trying`
        )
      },
    })

    toast.dismiss('restaurant-gps')
    setIsLocating(false)
    gpsAbortRef.current = null

    if (result.status === 'locked') {
      setCoords({ lat: result.position.lat, lng: result.position.lng })
      setLocationAccuracy(result.position.accuracy)
      setGpsStatus(`Location locked (+/-${Math.round(result.position.accuracy)}m)`)
      toast.success(`Location detected (+/-${Math.round(result.position.accuracy)}m)`)
    } else if (result.status === 'cancelled') {
      if (result.best) {
        setCoords({ lat: result.best.lat, lng: result.best.lng })
        setLocationAccuracy(result.best.accuracy)
        setGpsStatus(
          `Search stopped at +/-${Math.round(result.best.accuracy)}m — drag the pin to fine-tune or try again.`
        )
      } else {
        setGpsStatus('GPS search stopped — pin manually or try again.')
      }
    } else if (result.status === 'denied') {
      setLocationAccuracy(null)
      setGpsStatus(
        'Location permission is blocked. Allow location for this site in your browser settings, or pin manually.'
      )
      toast.error('Location permission blocked — allow it in browser settings.', { duration: 6000 })
    } else {
      setLocationAccuracy(null)
      setGpsStatus('GPS is not supported on this device — pin manually on the map')
      toast.error('Location not supported on this device')
    }
  }

  const onPickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingImg(true)
    try {
      const { front_image_url } = await restaurantShopApi.uploadFrontImage(file)
      setFrontImageUrl(front_image_url)
      toast.success('Storefront photo updated')
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      toast.error(err?.message || 'Could not upload photo')
    } finally {
      setUploadingImg(false)
      e.target.value = ''
    }
  }

  const placeOrder = async () => {
    if (items.length === 0) return toast.error('Your cart is empty')
    if (!urgent && !timeSlotId) return toast.error('Please select a delivery time slot')
    if (urgent && !urgentEnabled) return toast.error('Urgent delivery is not available right now')
    setPlacing(true)
    try {
      const lines = items.map((l) => ({ product_id: l.product.id, quantity: l.quantity, unit: l.unit, quality: l.quality }))
      const what = {
        customer_notes: notes.trim() || undefined,
        time_slot_id: urgent ? null : timeSlotId,
        requested_delivery_date: urgent ? undefined : localDateStr(selectedDay),
        urgent_delivery: urgent,
        address: address.trim() || undefined,
      }
      // One checkout = one order, however often the button is pressed on a weak signal.
      const { outcome } = await placeOrderOnce({
        storage: browserCheckoutStorage,
        scope: 'restaurant',
        content: { ...what, lines: checkoutLines(lines) },
        send: async (ref) => {
          const order = await restaurantShopApi.placeOrder(lines, {
            ...what,
            ...(coords ? { latitude: coords.lat, longitude: coords.lng } : {}),
            ...(frontImageUrl ? { front_image_url: frontImageUrl } : {}),
            ...ref,
          })
          return { order, already_placed: order.already_placed, content_tag: order.content_tag }
        },
        lookup: restaurantShopApi.getCheckoutOrder,
        confirmAnother: previousOrder.confirmAnother,
      })
      if (outcome === 'previous') return router.push('/restaurant/orders')
      clearCart()
      toast.success('Order placed!')
      router.push('/restaurant/orders')
    } catch (eCaught: unknown) {
      const e = asCaughtError(eCaught);
      toast.error(e?.message || 'Could not place the order')
    } finally {
      setPlacing(false)
    }
  }

  if (!ready) return null

  if (items.length === 0) {
    return (
      <div className="min-h-screen bg-gray-50 py-12 text-center px-4">
        <ShoppingCart className="w-14 h-14 text-gray-300 mx-auto mb-4" />
        <p className="text-gray-500 mb-5">Your cart is empty.</p>
        <Link href="/restaurant/shop"><Button>Browse catalog</Button></Link>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 py-6 sm:py-8 pb-24">
      {previousOrder.dialog}
      <div className="container mx-auto px-4 max-w-5xl">
        <h1 className="text-2xl md:text-3xl font-bold text-gray-900 mb-6">Checkout</h1>

        <div className="grid lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            {/* Delivery address (editable) */}
            <div className="bg-white rounded-xl p-6 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 bg-primary-100 rounded-full flex items-center justify-center">
                  <MapPin className="w-5 h-5 text-primary-600" />
                </div>
                <h2 className="text-xl font-semibold">Delivery Address</h2>
              </div>
              <p className="font-semibold text-gray-900 flex items-center gap-1.5 mb-2">
                <UtensilsCrossed className="w-4 h-4 text-primary-600" /> {info?.business_name}
                <span className="text-sm font-normal text-gray-500">· {info?.city}{info?.phone ? ` · ${info.phone}` : ''}</span>
              </p>
              <textarea
                aria-label="Delivery address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                rows={2}
                placeholder="Full delivery address"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500"
              />
              <div className="mt-3">
                {!showMapPicker && !coords && (
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowMapPicker(true)}
                      className="flex-1"
                    >
                      <MapPin className="w-4 h-4 mr-1.5 inline" />
                      Add Google Map Location
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={pinLocation}
                      disabled={isLocating}
                      className="flex-1"
                    >
                      {isLocating ? (
                        <Loader2 className="w-4 h-4 mr-1.5 inline animate-spin" />
                      ) : (
                        <MapPin className="w-4 h-4 mr-1.5 inline" />
                      )}
                      {isLocating ? 'Getting location...' : 'Get My Location'}
                    </Button>
                  </div>
                )}

                {gpsStatus && (
                  <p className={`mt-2 text-xs ${isLocating ? 'text-primary-600' : 'text-gray-600'}`}>
                    {gpsStatus}
                  </p>
                )}

                {coords && !showMapPicker && (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3">
                    <Check className="h-5 w-5 shrink-0 text-green-600" />
                    <span className="min-w-0 flex-1 text-sm text-green-700">
                      Location pinned ({coords.lat.toFixed(5)}, {coords.lng.toFixed(5)})
                      {locationAccuracy != null && (
                        <span className="text-green-600"> +/-{Math.round(locationAccuracy)}m</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowMapPicker(true)}
                      className="text-sm font-medium text-primary-600 hover:underline"
                    >
                      Change
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCoords(null)
                        setLocationAccuracy(null)
                        setGpsStatus(null)
                      }}
                      className="text-sm font-medium text-red-500 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                )}

                {showMapPicker && (
                  <GoogleMapPicker
                    lat={coords?.lat ?? DEFAULT_MAP_LAT}
                    lng={coords?.lng ?? DEFAULT_MAP_LNG}
                    accuracy={locationAccuracy}
                    isLocating={isLocating}
                    hasLocation={coords != null}
                    onLatLngChange={(lat, lng) => {
                      setCoords({ lat, lng })
                      setLocationAccuracy(null)
                    }}
                    onGetLocation={pinLocation}
                    onDone={() => {
                      gpsAbortRef.current?.abort()
                      setShowMapPicker(false)
                    }}
                    onCancel={() => {
                      gpsAbortRef.current?.abort()
                      setCoords(null)
                      setLocationAccuracy(null)
                      setGpsStatus(null)
                      setShowMapPicker(false)
                    }}
                  />
                )}
              </div>

              {/* Front image */}
              <div className="mt-4">
                <p className="text-sm font-medium text-gray-700 mb-1.5">Storefront photo (helps the rider find you)</p>
                {frontImageUrl ? (
                  <div className="relative inline-block">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={frontImageUrl} alt="Storefront" className="w-32 h-32 object-cover rounded-lg border" />
                    <button type="button" onClick={() => setFrontImageUrl(null)}
                      className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <label className="inline-flex items-center gap-2 px-3 py-2 border-2 border-dashed border-gray-300 rounded-lg cursor-pointer text-sm text-gray-600 hover:bg-gray-50 focus-within:ring-2 focus-within:ring-primary-500">
                    {uploadingImg ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
                    {uploadingImg ? 'Uploading…' : 'Add photo'}
                    <input type="file" accept="image/*" onChange={onPickImage} className="sr-only" disabled={uploadingImg} />
                  </label>
                )}
              </div>
            </div>

            {/* Delivery time */}
            <div className="bg-white rounded-xl p-6 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 bg-primary-100 rounded-full flex items-center justify-center">
                  <Clock className="w-5 h-5 text-primary-600" />
                </div>
                <h2 className="text-xl font-semibold">Delivery Time</h2>
              </div>

              {urgentEnabled && (
                <label className={`flex items-center justify-between gap-3 rounded-lg border-2 p-3 mb-3 cursor-pointer ${urgent ? 'border-amber-500 bg-amber-50' : 'border-gray-200'}`}>
                  <span className="flex items-center gap-2 font-medium text-gray-900">
                    <Zap className="w-4 h-4 text-amber-500" /> Urgent delivery
                    {delivery.urgent_eta ? <span className="text-xs font-normal text-gray-500">({delivery.urgent_eta})</span> : null}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{formatPriceShort(delivery.urgent_charge)}</span>
                    <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} className="w-4 h-4 rounded text-amber-600" />
                  </span>
                </label>
              )}

              {!urgent && (
                <>
                  {/* Today / Tomorrow */}
                  <div className="inline-flex rounded-lg bg-gray-100 p-1 mb-3">
                    {(['today', 'tomorrow'] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setSelectedDay(d)}
                        className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                          selectedDay === d ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600 hover:text-gray-800'
                        }`}
                      >
                        {d === 'today' ? 'Today' : 'Tomorrow'}
                      </button>
                    ))}
                  </div>

                  {slots.length === 0 ? (
                    <p className="text-sm text-gray-500">No delivery slots available {selectedDay === 'today' ? 'today' : 'tomorrow'}.</p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {slots.map((s) => {
                        const active = timeSlotId === s.id
                        const avail = getSlotAvailability(s, selectedDay, delivery.slot_cutoff_percent, pktWallClock())
                        const disabled = (s.available_slots ?? 1) <= 0 || avail.unavailable
                        return (
                          <button
                            key={s.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => setTimeSlotId(s.id)}
                            className={`rounded-lg border px-2 py-2 text-sm transition-colors ${
                              active ? 'border-primary-600 bg-primary-50 text-primary-700 font-semibold'
                                : disabled ? 'border-gray-100 text-gray-300 cursor-not-allowed'
                                : 'border-gray-200 text-gray-700 hover:border-primary-300'
                            }`}
                          >
                            {fmtTime(s.start_time)}–{fmtTime(s.end_time)}
                            {s.is_free_delivery_slot ? <span className="block text-[10px] text-green-600">Free delivery</span> : null}
                            {(s.available_slots ?? 1) <= 0
                              ? <span className="block text-[10px]">Full</span>
                              : avail.unavailable
                              ? <span className="block text-[10px]">{avail.reason === 'expired' ? 'Passed' : 'Closing'}</span>
                              : null}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Payment */}
            <div className="bg-white rounded-xl p-6 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 bg-primary-100 rounded-full flex items-center justify-center">
                  <CreditCard className="w-5 h-5 text-primary-600" />
                </div>
                <h2 className="text-xl font-semibold">Payment Method</h2>
              </div>
              <div className="rounded-lg border-2 border-primary-500 bg-primary-50 p-4 flex items-center justify-between">
                <span className="font-medium text-gray-900">Cash on Delivery</span>
                <span className="text-xs text-primary-700 font-semibold">Selected</span>
              </div>
            </div>

            {/* Notes */}
            <div className="bg-white rounded-xl p-6 shadow-sm">
              <h2 className="text-lg font-semibold mb-2">Order notes (optional)</h2>
              <textarea
                aria-label="Order notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500"
                placeholder="Anything our team should know about this order…"
              />
            </div>
          </div>

          {/* Summary */}
          <div className="lg:col-span-1">
            <div className="bg-white rounded-xl p-6 shadow-sm lg:sticky lg:top-24">
              <div className="flex items-center gap-2 mb-4">
                <Receipt className="w-5 h-5 text-gray-500" />
                <h2 className="text-lg font-bold text-gray-900">Order Summary</h2>
              </div>

              <div className="max-h-56 overflow-y-auto divide-y mb-4">
                {items.map((l) => (
                  <div key={`${l.product.id}::${l.quality}::${l.unit}`} className="py-2 flex justify-between gap-2 text-sm">
                    <span className="min-w-0">
                      <span className="text-gray-900">{l.product.name_en}</span>
                      <span className="text-gray-500"> · Q{l.quality} · {unitShort(l.unit)} × {l.quantity}</span>
                    </span>
                    <span className="font-medium text-gray-900 shrink-0">{formatPriceShort(l.unitPrice * l.quantity)}</span>
                  </div>
                ))}
              </div>

              <div className="space-y-2 text-sm border-t pt-3">
                <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{formatPriceShort(subtotal)}</span></div>
                <div className="flex justify-between text-gray-600">
                  <span>Delivery</span>
                  <span className={deliveryCharge === 0 ? 'text-green-600 font-semibold' : ''}>{deliveryCharge === 0 ? 'FREE' : formatPriceShort(deliveryCharge)}</span>
                </div>
                <div className="flex justify-between text-lg font-bold text-gray-900 border-t pt-2"><span>Total</span><span>{formatPriceShort(total)}</span></div>
              </div>

              <Button onClick={placeOrder} disabled={placing} fullWidth size="lg" className="mt-5">
                {placing ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Place Order'}
              </Button>
              <Link href="/restaurant/cart" className="block text-center text-primary-600 mt-3 hover:underline text-sm">Back to cart</Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

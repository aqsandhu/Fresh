'use client'

// Change-PIN page. Reachable from Settings → "PIN security" or any other
// surface that wants to let the user rotate their PIN. Reuses the same
// PinInput component used at register / login / checkout.
//
// Contract C2 flow:
//   - User WITHOUT a PIN:  new PIN → confirm → set-pin { pin }
//   - User WITH a PIN:     current PIN → new PIN → confirm →
//                          set-pin { pin, current_pin }. On success the
//                          backend revokes all sessions (sessions_revoked),
//                          so we toast, log out locally and redirect /login.

export const dynamic = 'force-dynamic'

import { asCaughtError } from '@/lib/caughtError';
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { m } from 'framer-motion'
import { ArrowLeft, ShieldCheck, Loader2 } from 'lucide-react'
import toast from 'react-hot-toast'
import PinInput from '@/components/auth/PinInput'
import FormError from '@/components/auth/FormError'
import { sanitizeRedirect } from '@/lib/utils'
import Button from '@/components/ui/Button'
import { authApi } from '@/lib/api'
import { useAuthStore } from '@/store/cartStore'
import { isWeakPin, WEAK_PIN_MESSAGE } from '@/lib/pinStrength'

type Stage = 'current' | 'create' | 'confirm'

export default function ChangePinPage() {
  const router = useRouter()
  const { isAuthenticated, hasHydrated, user, markPinVerified, logout } = useAuthStore()

  // null = still checking whether the account already has a PIN.
  const [hasPin, setHasPin] = useState<boolean | null>(null)
  const [stage, setStage] = useState<Stage>('create')
  const [currentPin, setCurrentPin] = useState('')
  const [pin, setPin] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [formError, setFormError] = useState('')

  useEffect(() => {
    if (!hasHydrated) return
    if (!isAuthenticated) {
      // Defer to client to avoid SSR window issue.
      if (typeof window !== 'undefined') {
        router.push('/login?redirect=/settings/pin')
      }
    }
  }, [hasHydrated, isAuthenticated, router])

  // Find out if the account already has a PIN — that decides whether we must
  // ask for the current PIN first (Contract C2).
  useEffect(() => {
    if (!isAuthenticated || !user?.phone) return
    let cancelled = false
    authApi
      .pinStatus(user.phone)
      .then((status) => {
        if (cancelled) return
        setHasPin(!!status.hasPin)
        setStage(status.hasPin ? 'current' : 'create')
      })
      .catch(() => {
        // If the check fails, assume a PIN exists — safer: the backend will
        // reject a missing current_pin with a clear error either way.
        if (!cancelled) {
          setHasPin(true)
          setStage('current')
        }
      })
    return () => {
      cancelled = true
    }
  }, [isAuthenticated, user?.phone])

  const handleCurrent = (entered: string) => {
    setFormError('')
    setCurrentPin(entered)
    setPin('')
    setPinConfirm('')
    setStage('create')
  }

  const handleFirst = (entered: string) => {
    setFormError('')
    // Same rule as the server (B33) — before the second entry.
    if (isWeakPin(entered)) {
      setFormError(WEAK_PIN_MESSAGE)
      setPin('')
      return
    }
    setPin(entered)
    setPinConfirm('')
    setStage('confirm')
  }

  const startOver = () => {
    setFormError('')
    resetFlow()
  }

  const resetFlow = () => {
    setStage(hasPin ? 'current' : 'create')
    setCurrentPin('')
    setPin('')
    setPinConfirm('')
  }

  const handleConfirm = async (entered: string) => {
    setFormError('')
    if (entered !== pin) {
      setFormError('The two PINs are not the same. Enter your new PIN again.')
      setStage('create')
      setPin('')
      setPinConfirm('')
      return
    }
    setIsSaving(true)
    try {
      const res = await authApi.setPin(entered, hasPin ? currentPin : undefined)
      if (res?.data?.sessions_revoked) {
        // Backend revoked every refresh token — this session is dead too.
        toast.success('PIN updated, please login again', { duration: 5000 })
        logout()
        router.push('/login')
        return
      }
      markPinVerified() // satisfies the checkout re-auth gate immediately
      toast.success('PIN updated')
      // Sent here right after a sign-in without a PIN → on to where they were going.
      const next = new URLSearchParams(window.location.search).get('redirect')
      router.push(next ? sanitizeRedirect(next) : '/profile')
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setFormError(err?.response?.data?.message || 'Could not update PIN. Please try again.')
      resetFlow()
    } finally {
      setIsSaving(false)
    }
  }

  const stageLabel =
    stage === 'current'
      ? 'Enter your current 4-digit PIN'
      : stage === 'create'
        ? 'Enter your new 4-digit PIN'
        : 'Re-enter to confirm'

  return (
    <div className="min-h-screen bg-gradient-to-br from-primary-50 via-white to-green-50 py-10 px-4">
      <div className="max-w-md mx-auto">
        <Link
          href="/profile"
          className="inline-flex items-center text-gray-500 hover:text-gray-700 text-sm mb-4"
        >
          <ArrowLeft className="w-4 h-4 mr-1" />
          Back to profile
        </Link>

        <m.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white rounded-2xl shadow-sm border border-gray-100 p-8"
        >
          <div className="flex items-center gap-3 mb-6">
            <div className="w-12 h-12 rounded-xl bg-primary-100 text-primary-700 flex items-center justify-center">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900">Change PIN</h1>
              <p className="text-sm text-gray-500">{stageLabel}</p>
            </div>
          </div>

          {hasPin === null ? (
            <div className="flex items-center justify-center gap-2 text-primary-600 py-4">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-sm font-medium">Loading…</span>
            </div>
          ) : (
            <PinInput
              key={stage}
              label={stage === 'current' ? 'Current PIN' : stage === 'create' ? 'New PIN' : 'Confirm PIN'}
              value={stage === 'current' ? currentPin : stage === 'create' ? pin : pinConfirm}
              onChange={stage === 'current' ? setCurrentPin : stage === 'create' ? setPin : setPinConfirm}
              onComplete={
                stage === 'current' ? handleCurrent : stage === 'create' ? handleFirst : handleConfirm
              }
              disabled={isSaving}
            />
          )}
          <div className="mt-4">
            <FormError message={formError} />
          </div>

          {isSaving && (
            <div className="flex items-center justify-center gap-2 text-primary-600 mt-4">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-sm font-medium">Saving…</span>
            </div>
          )}

          {stage !== 'current' && hasPin !== null && !isSaving && (
            <Button variant="ghost" onClick={startOver} className="mx-auto mt-4">
              Start over
            </Button>
          )}
        </m.div>
      </div>
    </div>
  )
}

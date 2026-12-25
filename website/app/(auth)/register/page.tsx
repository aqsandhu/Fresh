'use client'

// Register depends on Firebase Auth (browser-only) — opt out of static
// prerender so the firebase SDK isn't pulled into the build-time Node
// environment.
export const dynamic = 'force-dynamic'

import { asCaughtError } from '@/lib/caughtError';
import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { m, AnimatePresence } from 'framer-motion'
import { ArrowRight, ArrowLeft, Shield, Loader2, CheckCircle2 } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as z from 'zod'
import toast from 'react-hot-toast'
import { RecaptchaVerifier, signInWithPhoneNumber, ConfirmationResult } from 'firebase/auth'
import Button from '@/components/ui/Button'
import BrandLogo from '@/components/ui/BrandLogo'
import Input from '@/components/ui/Input'
import PinInput from '@/components/auth/PinInput'
import FormError from '@/components/auth/FormError'
import AutoHeight from '@/components/ui/AutoHeight'
import { useAuthStore } from '@/store/cartStore'
import { authApi } from '@/lib/api'
import { sanitizeRedirect } from '@/lib/utils'
import { getFirebaseAuth } from '@/lib/firebase'
import { firebaseErrorMessage } from '@/lib/firebase-errors'
import { isOtpBypassEnabled, isValidOtpBypassCode, otpBypassHint, resolveOtpMode, isCodeEntryMode, type OtpMode } from '@/lib/otpBypass'
import { isWeakPin, WEAK_PIN_MESSAGE } from '@/lib/pinStrength'

type Step = 'phone' | 'otp' | 'profile' | 'pin'

// ── Schemas ─────────────────────────────────────────────────────────────
const phoneSchema = z.object({
  phone: z
    .string()
    .min(1, 'Phone number is required')
    .regex(/^(\+92|0)?[0-9]{10,11}$/, 'Enter a valid Pakistani number (e.g. 03001234567)'),
})

const profileSchema = z.object({
  full_name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().email('Enter a valid email').optional().or(z.literal('')),
})

type PhoneForm = z.infer<typeof phoneSchema>
type ProfileForm = z.infer<typeof profileSchema>

export default function RegisterPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setAuth } = useAuthStore()

  const [step, setStep] = useState<Step>('phone')
  const [phone, setPhone] = useState(searchParams.get('phone') || '')
  const [normalizedPhone, setNormalizedPhone] = useState('')
  const [firebaseIdToken, setFirebaseIdToken] = useState('')
  const [verifiedOtpCode, setVerifiedOtpCode] = useState('')
  const [verificationToken, setVerificationToken] = useState<string | undefined>(undefined)
  // Shown under the boxes until the next try (never a pop-up that disappears).
  const [formError, setFormError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [otp, setOtp] = useState(['', '', '', '', '', ''])
  const [resendTimer, setResendTimer] = useState(0)
  const [otpMode, setOtpMode] = useState<OtpMode>(isOtpBypassEnabled() ? 'bypass' : 'firebase')
  const [otpChannel, setOtpChannel] = useState<'whatsapp' | 'sms' | undefined>(undefined)
  // PIN setup (final step)
  const [pin, setPin] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')
  const [pinStage, setPinStage] = useState<'create' | 'confirm'>('create')

  const confirmationResultRef = useRef<ConfirmationResult | null>(null)
  const recaptchaVerifierRef = useRef<RecaptchaVerifier | null>(null)
  const autoOtpStarted = useRef(false)

  // Resend countdown
  useEffect(() => {
    if (resendTimer <= 0) return
    const interval = setInterval(() => setResendTimer((t) => t - 1), 1000)
    return () => clearInterval(interval)
  }, [resendTimer])

  // Cleanup reCAPTCHA on unmount
  useEffect(() => {
    return () => {
      recaptchaVerifierRef.current?.clear()
    }
  }, [])

  const phoneForm = useForm<PhoneForm>({
    resolver: zodResolver(phoneSchema),
    defaultValues: { phone: searchParams.get('phone') || '' },
  })

  const profileForm = useForm<ProfileForm>({
    resolver: zodResolver(profileSchema),
  })

  // ── Initialize reCAPTCHA ──────────────────────────────────────────────
  const initRecaptcha = () => {
    recaptchaVerifierRef.current?.clear()
    recaptchaVerifierRef.current = new RecaptchaVerifier(
      getFirebaseAuth(),
      'recaptcha-container-register',
      { size: 'invisible' }
    )
    return recaptchaVerifierRef.current
  }

  // ── Send OTP ──────────────────────────────────────────────────────────
  const sendOtp = useCallback(async (phoneNumber: string, channel?: 'whatsapp' | 'sms') => {
    setIsLoading(true)
    setFormError('')
    try {
      const res = await authApi.sendOtp(phoneNumber, channel)
      const data = res.data

      if (data.userExists) {
        toast.error('This number is already registered. Please login with your PIN.')
        const redirect = searchParams.get('redirect')
        const loginParams = new URLSearchParams({ phone: phoneNumber })
        if (redirect) loginParams.set('redirect', redirect)
        router.push(`/login?${loginParams.toString()}`)
        return
      }

      setNormalizedPhone(data.phone)
      setPhone(phoneNumber)

      const mode = resolveOtpMode(data.mode)
      setOtpMode(mode)

      if (mode === 'bypass') {
        setStep('otp')
        setOtp(['', '', '', '', '', ''])
        setResendTimer(60)
        toast.success(otpBypassHint(), { duration: 6000 })
        return
      }

      if (mode === 'backend') {
        setOtpChannel(data.channel)
        setStep('otp')
        setOtp(['', '', '', '', '', ''])
        setResendTimer(60)
        toast.success(data.channel === 'whatsapp' ? 'Code sent on WhatsApp' : 'OTP sent via SMS')
        return
      }

      const verifier = initRecaptcha()
      const confirmation = await signInWithPhoneNumber(getFirebaseAuth(), data.phone, verifier)
      confirmationResultRef.current = confirmation

      setStep('otp')
      setOtp(['', '', '', '', '', ''])
      setResendTimer(60)
      toast.success('OTP sent via SMS')
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      const backendMsg = err?.response?.data?.message
      setFormError(backendMsg || firebaseErrorMessage(err, 'Failed to send OTP. Please try again.'))
      console.error('[OTP send error]', err)
      recaptchaVerifierRef.current?.clear()
      recaptchaVerifierRef.current = null
    } finally {
      setIsLoading(false)
    }
  }, [router, searchParams])

  useEffect(() => {
    const phoneParam = searchParams.get('phone')
    const shouldAutoOtp = searchParams.get('autoOtp') === '1'
    if (!shouldAutoOtp || !phoneParam || autoOtpStarted.current) return
    autoOtpStarted.current = true
    phoneForm.setValue('phone', phoneParam)
    sendOtp(phoneParam)
  }, [searchParams, sendOtp, phoneForm])

  const onPhoneSubmit = async (data: PhoneForm) => {
    setPhone(data.phone)
    await sendOtp(data.phone)
  }

  // ── Verify OTP → Go to profile step ───────────────────────────────────
  const verifyOtp = useCallback(async (code: string) => {
    if (code.length !== 6) return
    const codeEntry = isCodeEntryMode(otpMode)
    if (!codeEntry && !confirmationResultRef.current) return
    setIsLoading(true)
    setFormError('')
    try {
      if (codeEntry) {
        // The server checks the code NOW: a wrong one is refused on this page
        // and never leads on to the name.
        const pass = await authApi.checkOtpCode(normalizedPhone || phone, code, 'register')
        if (pass === undefined && otpMode === 'bypass' && !isValidOtpBypassCode(code)) {
          throw new Error('Wrong code. Please check it and try again.')
        }
        setVerificationToken(pass)
        setVerifiedOtpCode(code)
        setStep('profile')
        toast.success('Phone verified! Now set up your profile.')
        return
      }

      // Confirm OTP with Firebase → get ID token
      const result = await confirmationResultRef.current!.confirm(code)
      const idToken = await result.user.getIdToken()
      setFirebaseIdToken(idToken)
      setStep('profile')
      toast.success('Phone verified! Now set up your profile.')
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setFormError(
        err?.response?.data?.message || firebaseErrorMessage(err, 'Wrong code. Please check it and try again.')
      )
      // eslint-disable-next-line no-console
      console.error('[OTP verify error]', err)
      setOtp(['', '', '', '', '', ''])
      setTimeout(() => document.getElementById('rotp-0')?.focus(), 100)
    } finally {
      setIsLoading(false)
    }
  }, [otpMode, normalizedPhone, phone])

  // ── Complete Registration ─────────────────────────────────────────────
  // Two-stage: verify-register stores the user + tokens (so the next call
  // is authenticated), then we move to the PIN-setup step. The user can't
  // skip PIN — it's the primary login factor going forward.
  const onProfileSubmit = async (data: ProfileForm) => {
    setIsLoading(true)
    setFormError('')
    try {
      const res = isCodeEntryMode(otpMode)
        ? await authApi.verifyRegisterWithCode({
            phone: normalizedPhone,
            code: verifiedOtpCode,
            full_name: data.full_name.trim(),
            email: data.email || undefined,
            ...(verificationToken ? { verificationToken } : {}),
          })
        : await authApi.verifyRegister({
            idToken: firebaseIdToken,
            full_name: data.full_name,
            email: data.email || undefined,
          })

      const { user, tokens } = res.data

      setAuth(
        {
          id: user.id,
          name: user.full_name,
          phone: user.phone,
          email: user.email,
          role: user.role,
        },
        tokens
      )

      toast.success('Almost done — create your 4-digit PIN')
      setPinStage('create')
      setPin('')
      setPinConfirm('')
      setStep('pin')
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      const status: number | undefined = err?.response?.status
      const msg: string = err?.response?.data?.message || 'Registration failed. Please try again.'
      setFormError(msg)
      if (msg.includes('expired') || msg.includes('not found')) {
        setStep('phone')
      } else if (status === 401 || (status === 400 && /otp|code/i.test(msg))) {
        // The pass ran out (or an older server checks the code only here):
        // back to the code step, with the reason.
        setVerifiedOtpCode('')
        setVerificationToken(undefined)
        setOtp(['', '', '', '', '', ''])
        setStep('otp')
        setTimeout(() => document.getElementById('rotp-0')?.focus(), 100)
      }
    } finally {
      setIsLoading(false)
    }
  }

  // ── Set PIN (final step) ─────────────────────────────────────────────
  // Two-stage entry: enter PIN → re-enter to confirm → POST /auth/set-pin.
  // The user is already authenticated by this point (verifyRegister set
  // tokens), so the call goes through the standard auth interceptor.
  const handlePinFirstEntry = (entered: string) => {
    setFormError('')
    // The server refuses an easy PIN (B33) — say so now, not after the
    // customer has typed it twice.
    if (isWeakPin(entered)) {
      setFormError(WEAK_PIN_MESSAGE)
      setPin('')
      return
    }
    setPin(entered)
    setPinConfirm('')
    setPinStage('confirm')
  }

  const handlePinConfirm = async (confirmed: string) => {
    if (confirmed !== pin) {
      setFormError('The two PINs are not the same. Choose your PIN again.')
      setPin('')
      setPinConfirm('')
      setPinStage('create')
      return
    }
    setIsLoading(true)
    setFormError('')
    try {
      await authApi.setPin(confirmed)
      toast.success('PIN set! You can use it next time you log in.')
      const redirectTo = sanitizeRedirect(searchParams.get('redirect'))
      router.push(redirectTo)
    } catch (errCaught: unknown) {
      const err = asCaughtError(errCaught);
      setFormError(err?.response?.data?.message || 'Your PIN could not be saved. Please try again.')
      setPin('')
      setPinConfirm('')
      setPinStage('create')
    } finally {
      setIsLoading(false)
    }
  }

  // ── Resend OTP ────────────────────────────────────────────────────────
  const handleResend = async (channel?: 'whatsapp' | 'sms') => {
    await sendOtp(phone, channel)
  }

  // ── OTP Input Handlers ────────────────────────────────────────────────
  const handleOtpChange = (index: number, value: string) => {
    if (!/^\d*$/.test(value)) return
    if (value.length > 1) {
      const digits = value.replace(/\D/g, '').split('').slice(0, 6)
      const newOtp = [...otp]
      digits.forEach((d, i) => { if (index + i < 6) newOtp[index + i] = d })
      setOtp(newOtp)
      const nextIdx = Math.min(index + digits.length, 5)
      document.getElementById(`rotp-${nextIdx}`)?.focus()
      if (newOtp.every((d) => d !== '')) verifyOtp(newOtp.join(''))
      return
    }
    const newOtp = [...otp]
    newOtp[index] = value
    setOtp(newOtp)
    if (value && index < 5) document.getElementById(`rotp-${index + 1}`)?.focus()
    if (index === 5 && value) verifyOtp(newOtp.join(''))
  }

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !otp[index] && index > 0) {
      document.getElementById(`rotp-${index - 1}`)?.focus()
    }
  }

  // ── Step Indicator ────────────────────────────────────────────────────
  const steps = [
    { key: 'phone', label: 'Phone' },
    { key: 'otp', label: 'OTP' },
    { key: 'profile', label: 'Name' },
    { key: 'pin', label: 'PIN' },
  ]
  const currentStepIndex = step === 'pin'
    ? steps.length - 1
    : steps.findIndex((s) => s.key === step)

  return (
    <div className="min-h-screen overflow-x-hidden bg-gradient-to-br from-primary-50 via-white to-green-50 flex items-center justify-center py-12 px-4">
      {/* Invisible reCAPTCHA container required by Firebase */}
      <div id="recaptcha-container-register" />
      <m.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="w-full max-w-md"
      >
        <div className="bg-white rounded-2xl shadow-xl border border-gray-100 p-8">
          {/* Logo */}
          <div className="text-center mb-6">
            <div className="flex justify-center mb-4">
              <BrandLogo imgClassName="h-16 w-auto max-w-none object-contain" />
            </div>
            <h1 className="text-2xl font-bold text-gray-900">Create Account</h1>
            <p className="text-gray-500 mt-1 text-sm">Join Fresh Bazar for fresh groceries</p>
          </div>

          {/* Step Indicators */}
          <div className="flex items-center justify-center gap-2 mb-8">
            {steps.map((s, i) => (
              <div key={s.key} className="flex items-center gap-2">
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition-all ${
                  i < currentStepIndex
                    ? 'bg-primary-600 text-white'
                    : i === currentStepIndex
                    ? 'bg-primary-100 text-primary-700 ring-2 ring-primary-300'
                    : 'bg-gray-100 text-gray-500'
                }`}>
                  {i < currentStepIndex ? <CheckCircle2 className="w-4 h-4" /> : i + 1}
                </div>
                {i < steps.length - 1 && (
                  <div className={`w-8 h-0.5 ${i < currentStepIndex ? 'bg-primary-500' : 'bg-gray-200'}`} />
                )}
              </div>
            ))}
          </div>

          {/* Create Account guidance now shows via the global InstructionsPopup
              (lightbulb icon) — page key "register", CREATE_TIPS fallback. */}
          <AutoHeight>
          <AnimatePresence mode="wait" initial={false}>
            {/* ── Step 1: Phone ──────────────────────────────────────── */}
            {step === 'phone' && (
              <m.div key="phone" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2, ease: 'easeInOut' }}>
                <form onSubmit={phoneForm.handleSubmit(onPhoneSubmit)} className="space-y-5">
                  <Input
                    label="Phone Number"
                    placeholder="03XX-XXXXXXX"
                    type="tel"
                    {...phoneForm.register('phone')}
                    error={phoneForm.formState.errors.phone?.message}
                  />
                  <FormError message={formError} />

                  <Button type="submit" fullWidth isLoading={isLoading} size="lg">
                    Send Verification Code
                    <ArrowRight className="w-5 h-5 ml-2" />
                  </Button>
                </form>
              </m.div>
            )}

            {/* ── Step 2: OTP ────────────────────────────────────────── */}
            {step === 'otp' && (
              <m.div key="otp" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2, ease: 'easeInOut' }}>
                <div className="space-y-6">
                  <p className="text-center text-sm text-gray-500">
                    {isOtpBypassEnabled() ? (
                      <span className="text-amber-600">{otpBypassHint()}</span>
                    ) : (
                      <>Enter the OTP sent to <span className="font-semibold text-gray-700">{normalizedPhone}</span> via {otpChannel === 'whatsapp' ? 'WhatsApp' : 'SMS'}</>
                    )}
                  </p>

                  <div className="flex justify-center gap-1.5 sm:gap-2.5 max-w-full">
                    {otp.map((digit, index) => (
                      <input
                        key={index}
                        id={`rotp-${index}`}
                        aria-label={`Code digit ${index + 1} of 6`}
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={digit}
                        onChange={(e) => handleOtpChange(index, e.target.value)}
                        onKeyDown={(e) => handleOtpKeyDown(index, e)}
                        onFocus={(e) => e.target.select()}
                        autoComplete={index === 0 ? 'one-time-code' : 'off'}
                        autoFocus={index === 0}
                        className="flex-1 min-w-0 max-w-[3rem] w-10 h-12 sm:w-12 sm:h-14 text-center text-lg sm:text-xl font-bold border-2 border-gray-200 rounded-lg sm:rounded-xl focus:border-primary-500 focus:ring-2 focus:ring-primary-100 outline-none transition-all bg-gray-50 focus:bg-white"
                        disabled={isLoading}
                      />
                    ))}
                  </div>
                  <FormError message={formError} />

                  <Button
                    onClick={() => verifyOtp(otp.join(''))}
                    fullWidth
                    isLoading={isLoading}
                    disabled={otp.some((d) => !d)}
                    size="lg"
                  >
                    Verify Phone
                    <ArrowRight className="w-5 h-5 ml-2" />
                  </Button>

                  <div className="text-center">
                    {resendTimer > 0 ? (
                      <p className="text-sm text-gray-500">
                        Resend in <span className="font-semibold text-gray-700">{resendTimer}s</span>
                      </p>
                    ) : (
                      <div className="flex flex-col items-center gap-1">
                        <button
                          onClick={() => handleResend()}
                          disabled={isLoading}
                          className="text-sm text-primary-600 font-medium hover:text-primary-700 px-3 py-1.5 rounded-lg hover:bg-primary-50 transition-colors disabled:opacity-50"
                        >
                          Resend OTP
                        </button>
                        {otpMode === 'backend' && otpChannel === 'whatsapp' && (
                          <button
                            onClick={() => handleResend('sms')}
                            disabled={isLoading}
                            className="text-xs text-gray-500 underline hover:text-gray-700 disabled:opacity-50"
                          >
                            WhatsApp not received? Send via SMS
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <button
                    onClick={() => { setStep('phone'); setFormError(''); setOtp(['', '', '', '', '', '']) }}
                    className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 mx-auto transition-colors"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Change number
                  </button>
                </div>
              </m.div>
            )}

            {/* ── Step 3: Name ───────────────────────────────────────── */}
            {step === 'profile' && (
              <m.div key="profile" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2, ease: 'easeInOut' }}>
                <div className="mb-4 flex items-center gap-2 bg-green-50 text-green-700 text-sm px-4 py-2.5 rounded-xl">
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                  <span>Phone verified! One more step before your PIN.</span>
                </div>

                <form onSubmit={profileForm.handleSubmit(onProfileSubmit)} className="space-y-4">
                  <Input
                    label="Full Name"
                    placeholder="Enter your full name"
                    {...profileForm.register('full_name')}
                    error={profileForm.formState.errors.full_name?.message}
                  />

                  <Input
                    label="Email (Optional)"
                    type="email"
                    placeholder="your@email.com"
                    {...profileForm.register('email')}
                    error={profileForm.formState.errors.email?.message}
                  />
                  <FormError message={formError} />

                  <Button type="submit" fullWidth isLoading={isLoading} size="lg">
                    Continue to PIN
                    <ArrowRight className="w-5 h-5 ml-2" />
                  </Button>
                </form>
              </m.div>
            )}

            {/* ── Step 4: Set 4-digit PIN ──────────────────────────────── */}
            {step === 'pin' && (
              <m.div
                key="pin"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2, ease: 'easeInOut' }}
              >
                <div className="text-center mb-6">
                  <h2 className="text-xl font-semibold text-gray-900">
                    {pinStage === 'create' ? 'Choose your 4-digit PIN' : 'Confirm your PIN'}
                  </h2>
                  <p className="text-sm text-gray-500 mt-2">
                    {pinStage === 'create'
                      ? 'You will use this PIN every time you login — quick and easy, no OTP needed.'
                      : 'Enter the same PIN again to confirm.'}
                  </p>
                </div>
                <PinInput
                  key={pinStage} /* remount = clear focus + value cleanly */
                  label={pinStage === 'create' ? 'New PIN' : 'Confirm PIN'}
                  value={pinStage === 'create' ? pin : pinConfirm}
                  onChange={pinStage === 'create' ? setPin : setPinConfirm}
                  onComplete={pinStage === 'create' ? handlePinFirstEntry : handlePinConfirm}
                  disabled={isLoading}
                />
                <div className="mt-4">
                  <FormError message={formError} />
                </div>
                {isLoading && (
                  <p className="text-center text-sm text-gray-500 mt-4">Saving PIN…</p>
                )}
                {pinStage === 'confirm' && !isLoading && (
                  <button
                    onClick={() => { setPin(''); setPinConfirm(''); setPinStage('create') }}
                    className="block mx-auto mt-4 text-sm text-gray-500 hover:text-gray-700"
                  >
                    Start over
                  </button>
                )}
              </m.div>
            )}
          </AnimatePresence>
          </AutoHeight>

          {/* Divider */}
          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-gray-200" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-2 bg-white text-gray-500">or</span>
            </div>
          </div>

          <p className="text-center text-gray-600">
            Already have an account?{' '}
            <Link href="/login" className="text-primary-600 font-semibold hover:text-primary-700">
              Login
            </Link>
          </p>

          <p className="mt-6 text-xs text-center text-gray-500">
            By creating an account, you agree to our{' '}
            <Link href="/terms" className="text-primary-600 hover:underline">Terms</Link>
            {' '}and{' '}
            <Link href="/privacy" className="text-primary-600 hover:underline">Privacy Policy</Link>
          </p>

          <div className="mt-4 flex items-center justify-center gap-2 text-xs text-gray-500">
            <Shield className="w-3.5 h-3.5" />
            <span>Phone verified via OTP for your security</span>
          </div>
        </div>
      </m.div>
    </div>
  )
}

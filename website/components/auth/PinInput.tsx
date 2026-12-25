'use client'

// Reusable 4-digit PIN input. Used on:
//   - register flow (set initial PIN after OTP success)
//   - login page (every-login PIN entry)
//   - settings (change PIN)
//   - checkout (re-auth when inactive)
//
// Single source of truth so the keyboard / focus / paste / autofill
// behaviour stays consistent everywhere. Caller controls value via
// `value` + `onChange(string)` and decides when to submit.

import { useEffect, useRef } from 'react'

interface PinInputProps {
  /** Exactly 4 digits, or fewer while typing. */
  value: string
  onChange: (next: string) => void
  /** Auto-submit handler — fires the moment 4 digits are entered. */
  onComplete?: (pin: string) => void
  disabled?: boolean
  autoFocus?: boolean
  /** Hide the digits as the user types (for shoulder-surfing protection). */
  mask?: boolean
  /** Smaller boxes for tight mobile layouts (e.g. dual PIN entry). */
  size?: 'default' | 'compact'
  /** Spoken name of the boxes, e.g. "New PIN" (screen readers: "New PIN digit 1 of 4"). */
  label?: string
}

const LENGTH = 4

export default function PinInput({
  value,
  onChange,
  onComplete,
  disabled,
  autoFocus = true,
  mask = true,
  size = 'default',
  label = 'PIN',
}: PinInputProps) {
  const refs = useRef<Array<HTMLInputElement | null>>([])

  // Pad value to 4 chars so each box always renders.
  const cells = (value + '____').slice(0, LENGTH).split('')

  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus()
  }, [autoFocus])

  // After a refused PIN the boxes are empty and usable again: put the cursor
  // back, so the next try is just typing.
  const wasDisabled = useRef(false)
  useEffect(() => {
    if (disabled) {
      wasDisabled.current = true
    } else if (wasDisabled.current) {
      wasDisabled.current = false
      if (autoFocus && value === '') refs.current[0]?.focus()
    }
  }, [disabled, autoFocus, value])

  const setCharAt = (index: number, char: string) => {
    if (!char) {
      onChange(value.slice(0, index))
      return
    }
    const next = (value.slice(0, index) + char).slice(0, LENGTH)
    onChange(next)
    if (next.length === LENGTH) onComplete?.(next)
  }

  const handleInput = (i: number, raw: string) => {
    if (disabled) return
    const digits = raw.replace(/\D/g, '')
    if (!digits) {
      setCharAt(i, '')
      return
    }
    // Pasting / autofill: spread digits across cells starting at i
    if (digits.length > 1) {
      const next = (value.slice(0, i) + digits).slice(0, LENGTH)
      onChange(next)
      const nextIdx = Math.min(i + digits.length, LENGTH - 1)
      refs.current[nextIdx]?.focus()
      if (next.length === LENGTH) onComplete?.(next)
      return
    }
    setCharAt(i, digits[0])
    // The digits always fill from the left, whichever box was tapped.
    refs.current[Math.min(i, value.length, LENGTH - 2) + 1]?.focus()
  }

  const handleKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      e.preventDefault()
      if (value.length === 0) return

      if (i < value.length) {
        onChange(value.slice(0, i))
        refs.current[Math.max(0, i - 1)]?.focus()
      } else {
        onChange(value.slice(0, -1))
        refs.current[Math.max(0, value.length - 2)]?.focus()
      }
      return
    }
    if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus()
    if (e.key === 'ArrowRight' && i < LENGTH - 1) refs.current[i + 1]?.focus()
  }

  const boxClass =
    size === 'compact'
      ? 'w-10 h-11 sm:w-11 sm:h-12 text-lg sm:text-xl rounded-lg'
      : 'w-11 h-12 sm:w-14 sm:h-16 text-xl sm:text-2xl rounded-xl'

  return (
    <div
      className={`flex justify-center ${size === 'compact' ? 'gap-2 sm:gap-2.5' : 'gap-2.5 sm:gap-3'}`}
      dir="ltr"
    >
      {cells.map((c, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el }}
          type={mask ? 'password' : 'text'}
          inputMode="numeric"
          // Not 'one-time-code': the phone then offered the SMS code as the PIN.
          autoComplete="off"
          // Room for a pasted PIN; one box still shows one digit.
          maxLength={LENGTH}
          aria-label={`${label} digit ${i + 1} of ${LENGTH}`}
          value={c === '_' ? '' : c}
          onChange={(e) => handleInput(i, e.target.value)}
          onKeyDown={(e) => handleKey(i, e)}
          onFocus={(e) => e.target.select()}
          disabled={disabled}
          className={`${boxClass} text-center font-bold border-2 border-gray-200 bg-gray-50 focus:bg-white focus:border-primary-500 focus:ring-2 focus:ring-primary-100 outline-none transition-all disabled:opacity-50`}
        />
      ))}
    </div>
  )
}

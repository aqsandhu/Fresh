import Link from 'next/link'
import { Shield } from 'lucide-react'

/** Under the sign-in form: the way to register, and why a code is asked. */
export function LoginFooter() {
  return (
    <>
      {/* Divider */}
      <div className="relative my-6">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t border-gray-200" />
        </div>
        <div className="relative flex justify-center text-sm">
          <span className="px-2 bg-white text-gray-500">or</span>
        </div>
      </div>

      {/* Register Link */}
      <p className="text-center text-gray-600">
        Don&apos;t have an account?{' '}
        <Link href="/register" className="text-primary-600 font-semibold hover:text-primary-700">
          Register
        </Link>
      </p>

      {/* Security Note */}
      <div className="mt-6 flex items-center justify-center gap-2 text-xs text-gray-500">
        <Shield className="w-3.5 h-3.5" />
        <span>OTP verification keeps your account secure</span>
      </div>
    </>
  )
}

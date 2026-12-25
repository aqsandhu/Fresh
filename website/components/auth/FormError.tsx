/**
 * What went wrong, right under the boxes it is about. It stays until the next
 * try — the small pop-up it replaces was cut off and gone after a few seconds.
 */
export default function FormError({ message }: { message: string }) {
  if (!message) return null
  return (
    <p
      role="alert"
      className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-center text-sm font-medium text-red-700 break-words"
    >
      {message}
    </p>
  )
}

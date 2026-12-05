/** Kept outside aria-busy forms so their pending state is announced immediately. */
export function FormStatus({ children }: { readonly children: React.ReactNode }) {
  return (
    <p className="sr-only" role="status">
      {children}
    </p>
  )
}

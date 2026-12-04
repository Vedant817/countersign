export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NODE_ENV === 'production') {
    const { publicBaseUrl } = await import('./lib/public-base-url')
    publicBaseUrl()
  }
}

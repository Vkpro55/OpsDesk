export class ApiError extends Error {
  status: number
  code: string
  details?: unknown
  requestId?: string

  constructor(status: number, code: string, message: string, details?: unknown, requestId?: string) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
    this.requestId = requestId
  }
}

let accessToken: string | null = null

export const setAccessToken = (token: string | null) => {
  accessToken = token
}

export const getAccessToken = () => accessToken

// One refresh at a time: the server revokes the whole session if a refresh token is used twice.
let refreshing: Promise<void> | null = null

export function refreshAccessToken() {
  refreshing ??= post<{ accessToken: string }>('/auth/refresh', {})
    .then((res) => setAccessToken(res.accessToken))
    .catch((err) => {
      setAccessToken(null)
      throw err
    })
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

export const get = <T>(path: string) => request<T>(path)

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const post = <T>(path: string, body: unknown) => request<T>(path, json('POST', body))

export const patch = <T>(path: string, body: unknown) => request<T>(path, json('PATCH', body))

export const del = (path: string) => request<null>(path, { method: 'DELETE' })

// Multipart: the browser sets the Content-Type with its boundary.
export const postForm = <T>(path: string, form: FormData) => request<T>(path, { method: 'POST', body: form })

export const getBlob = (path: string) => request<Blob>(path, {}, false, 'blob')

async function request<T>(path: string, init: RequestInit = {}, retried = false, as: 'json' | 'blob' = 'json'): Promise<T> {
  const headers = new Headers(init.headers)
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
  const res = await fetch(`/api/v1${path}`, { ...init, headers })

  if (res.status === 401 && accessToken && !retried && !path.startsWith('/auth/')) {
    await refreshAccessToken()
    return request<T>(path, init, true, as)
  }

  if (res.ok && as === 'blob') return (await res.blob()) as T
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error?.code ?? 'UNKNOWN_ERROR',
      data?.error?.message ?? 'Something went wrong. Please try again.',
      data?.error?.details,
      data?.error?.requestId,
    )
  }
  return data as T
}

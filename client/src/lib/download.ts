import { getBlob } from './api'

// Files behind auth: fetched with the access token (a plain link wouldn't send
// it), then handed to the browser as a download.
export async function download(path: string, filename: string) {
  const url = URL.createObjectURL(await getBlob(path))
  const link = Object.assign(document.createElement('a'), { href: url, download: filename })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

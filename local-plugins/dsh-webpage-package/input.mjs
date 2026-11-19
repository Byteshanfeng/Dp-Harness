/** URL intake shared by the panel and authenticated Host routes. */
import Papa from 'papaparse'

/** An actionable input or task failure, transported as a stable locale key. */
export class PackageError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status }
}

/** Normalize a user URL, preserving query parameters and rejecting embedded credentials. */
export function normalizeURL(input) {
  if (typeof input !== 'string' || input.length > 8192) throw new PackageError('INVALID_URL')
  let url
  try { url = new URL(input.trim()) } catch (error) { throw new PackageError('INVALID_URL') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new PackageError('INVALID_URL')
  url.hash = ''
  return url.href
}

/** Parse pasted lines or an RFC CSV with a URL column; reject partial imports atomically. */
export function parseImport(text, format, maxURLs, maxBytes) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > maxBytes) throw new PackageError('IMPORT_TOO_LARGE')
  let cells
  if (format === 'csv') {
    const parsed = Papa.parse(text.replace(/^\uFEFF/, ''), { skipEmptyLines: 'greedy' })
    if (parsed.errors.length || !parsed.data.length) throw new PackageError('INVALID_IMPORT')
    const first = parsed.data[0]
    if (parsed.data.some(row => row.length !== first.length)) throw new PackageError('INVALID_IMPORT')
    const header = first.findIndex(value => /^(url|网址|链接)$/i.test(value.trim()))
    const column = header === -1 ? 0 : header
    cells = (header === -1 ? parsed.data : parsed.data.slice(1)).map(row => row[column])
  } else cells = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (!cells.length || cells.length > maxURLs) throw new PackageError('INVALID_IMPORT')
  return [...new Set(cells.map(normalizeURL))]
}

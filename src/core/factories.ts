import type { PDFHTTPSourceInput } from './types.js'
import { PDFError } from './errors.js'
import {
	buildPDFRangeHeaders,
	checkPDFSignal,
	quotePDFFaultText,
	renderPDFRangeResponse,
	requestPDFRange,
} from './helpers.js'
import { parsePDFRangeResponse } from './parsers.js'
import { PDFHTTPSource } from './sources/PDFHTTPSource.js'
import { PDFMemorySource } from './sources/PDFMemorySource.js'

/**
 * Creates a random-access {@link PDFMemorySource} over an in-memory PDF byte array.
 *
 * @param bytes - Complete PDF byte buffer
 * @returns In-memory PDF byte source
 *
 * @example
 * ```ts
 * const source = createPDFMemorySource(new Uint8Array([37, 80, 68, 70]))
 * source.size // 4
 * ```
 */
export function createPDFMemorySource(bytes: Uint8Array): PDFMemorySource {
	return new PDFMemorySource(bytes)
}

/**
 * Creates a {@link PDFHTTPSource} after probing HTTP `206` byte-range support with `Range: bytes=0-0`.
 *
 * @remarks
 * Discards the probe response body and validates a `206` status with a readable `Content-Range`
 * header starting at byte `0`. Rejects with `SOURCE` when the server returns `200` (ignoring ranges),
 * another status, or an unreadable `Content-Range` header.
 *
 * @param url - Remote PDF URL
 * @param options - Optional headers, custom `fetch`, piece cap, and abort signal
 * @returns Probed HTTP range source
 * @throws {@link PDFError} With `SOURCE` when range support is missing, or `ABORT` when aborted
 *
 * @example
 * ```ts
 * const source = await createPDFHTTPSource('https://example.com/document.pdf')
 * ```
 */
export async function createPDFHTTPSource(
	url: string | URL,
	options?: PDFHTTPSourceInput,
): Promise<PDFHTTPSource> {
	const { signal, ...request } = options ?? {}
	checkPDFSignal(signal, 'The HTTP range probe')
	const address = String(url)
	const response = await requestPDFRange(
		request.fetch ?? globalThis.fetch,
		address,
		buildPDFRangeHeaders(request.headers, 0, 0),
		signal,
	)
	await response.body?.cancel()
	const range = parsePDFRangeResponse(response)
	if (range === undefined || range[0] !== 0) {
		throw new PDFError(
			response.status === 200
				? `The server at ${quotePDFFaultText(address)} ignores range requests; a PDF HTTP source requires byte ranges.`
				: `The server at ${quotePDFFaultText(address)} answered a one-byte range probe with ${renderPDFRangeResponse(response)}; expected 206 with Content-Range.`,
			{ code: 'SOURCE', context: { url: address, status: response.status } },
		)
	}
	return new PDFHTTPSource(url, { ...request, size: range[2] })
}

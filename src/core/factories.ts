import type {
	PDFDocumentOptions,
	PDFHTTPSourceInput,
	PDFJobSource,
	PDFPageAnalyzerOptions,
	PDFPageInterface,
	PDFPageRendererInput,
	PDFSourceInput,
	PDFSourceInterface,
} from './types.js'
import { PDFPageAnalyzer } from './analyzers/PDFPageAnalyzer.js'
import { PDF_DEFAULT_STRIP_ROWS } from './constants.js'
import { PDFDocument } from './documents/PDFDocument.js'
import { PDFError } from './errors.js'
import {
	buildPDFRangeHeaders,
	checkPDFSignal,
	describePDFRangeResponse,
	describePDFReceivedValue,
	quotePDFFaultText,
	requestPDFRange,
	resolvePDFRenderDimensions,
} from './helpers.js'
import { parsePDFRangeResponse } from './parsers.js'
import { PDFPageRenderer } from './renderers/PDFPageRenderer.js'
import { PDFHTTPSource } from './sources/PDFHTTPSource.js'
import { PDFInMemorySource } from './sources/PDFInMemorySource.js'
import { isPDFPositiveInteger } from './validators.js'

/**
 * Creates a random-access {@link PDFInMemorySource} over an in-memory PDF byte array.
 *
 * @param bytes - Complete PDF byte buffer
 * @returns In-memory PDF byte source
 *
 * @example
 * ```ts
 * const source = createPDFInMemorySource(new Uint8Array([37, 80, 68, 70]))
 * source.size // 4
 * ```
 */
export function createPDFInMemorySource(bytes: Uint8Array): PDFInMemorySource {
	return new PDFInMemorySource(bytes)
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
				: `The server at ${quotePDFFaultText(address)} answered a one-byte range probe with ${describePDFRangeResponse(response)}; expected 206 with Content-Range.`,
			{ code: 'SOURCE', context: { url: address, status: response.status } },
		)
	}
	return new PDFHTTPSource(url, { ...request, size: range[2] })
}

/**
 * Creates and opens a random-access PDF document over bytes or a {@link PDFSourceInterface}.
 *
 * @remarks
 * Validates the `%PDF-` header, scans the trailing 64 KiB for `startxref`, walks `/Prev` chains with
 * cycle and hop-cap protection, refuses `/Encrypt` dictionaries with `ENCRYPTED`, and reads `/Root`
 * and the `/Pages` count without loading unrelated pages or streams.
 *
 * @param source - PDF byte array or random-access byte source
 * @param options - Optional safety cap overrides and abort signal
 * @returns The opened document, ready for lazy page and object reads
 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `CYCLE`, `ENCRYPTED`, `ABORT`, or `SOURCE` on failure
 *
 * @example
 * ```ts
 * const document = await createPDFDocument(bytes)
 * const page = await document.page(0)
 * ```
 */
export async function createPDFDocument(
	source: PDFSourceInput,
	options?: PDFDocumentOptions,
): Promise<PDFDocument> {
	const document = new PDFDocument(
		source instanceof Uint8Array ? new PDFInMemorySource(source) : source,
		options,
	)
	await document.open()
	return document
}

/**
 * Creates a page renderer sized by the grid, DPI, or explicit pixel options.
 *
 * @remarks
 * Without `align`, explicit `width` and `height` keep their exact pixel size and `dpi` scales the
 * page; otherwise {@link computePDFGrid} aligns the raster to the vision token grid. `rows` sets the
 * strip height. Default: `64`.
 *
 * @param page - Resolved page to render
 * @param options - Optional sizing and strip height
 * @returns A renderer whose `strips`, `render`, and `scan` read the page
 * @throws {@link PDFError} With `FORMAT` when a size option or `rows` is invalid
 *
 * @example
 * ```ts
 * const renderer = createPDFPageRenderer(page, { preset: 'dense' })
 * const raster = await renderer.render()
 * ```
 */
export function createPDFPageRenderer(
	page: PDFPageInterface,
	options?: PDFPageRendererInput,
): PDFPageRenderer {
	const rows = options?.rows ?? PDF_DEFAULT_STRIP_ROWS
	if (!isPDFPositiveInteger(rows)) {
		throw new PDFError(
			`A page renderer needs rows to be a positive integer; it received ${describePDFReceivedValue(rows)}.`,
			{ code: 'FORMAT', context: { rows } },
		)
	}
	const { width, height } = resolvePDFRenderDimensions(page.width, page.height, options)
	return new PDFPageRenderer(page, { width, height, rows })
}

/**
 * Creates a page analyzer that extracts reading-order text and profiles what the page draws.
 *
 * @param page - Resolved page to analyze
 * @param options - Optional text layout thresholds
 * @returns An analyzer whose `text` and `profile` share one interpretation pass; creating it reads nothing
 * @throws {@link PDFError} With `FORMAT` when a layout threshold is not a finite number of at least `0`
 *
 * @example
 * ```ts
 * const analyzer = createPDFPageAnalyzer(page)
 * inferPDFPageCategory(await analyzer.profile()) // 'digital'
 * ```
 */
export function createPDFPageAnalyzer(
	page: PDFPageInterface,
	options?: PDFPageAnalyzerOptions,
): PDFPageAnalyzer {
	return new PDFPageAnalyzer(page, options)
}

/**
 * Creates the byte source a {@link PDFJobSource} names: a memory source over its bytes, or a probed HTTP range source.
 *
 * @param source - Job source to open
 * @param options - Optional `signal` cancelling the HTTP range probe
 * @returns A random-access byte source over the job's PDF
 * @throws {@link PDFError} With `SOURCE` when a URL server lacks byte ranges, or `ABORT` when aborted
 *
 * @example
 * ```ts
 * const source = await createPDFJobSource({ via: 'bytes', bytes: new Uint8Array([37, 80, 68, 70]) })
 * source.size // 4
 * ```
 */
export async function createPDFJobSource(
	source: PDFJobSource,
	options?: { readonly signal?: AbortSignal },
): Promise<PDFSourceInterface> {
	const signal = options?.signal
	if (source.via === 'bytes') return createPDFInMemorySource(source.bytes)
	const { url, headers, piece } = source
	return createPDFHTTPSource(url, {
		...(headers === undefined ? {} : { headers }),
		...(piece === undefined ? {} : { piece }),
		...(signal === undefined ? {} : { signal }),
	})
}

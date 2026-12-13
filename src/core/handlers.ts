import type { PDFDocumentInterface, PDFJob, PDFJobOutcome, PDFSourceInput } from './types.js'
import { pickDefined } from '@orkestrel/contract'
import { encodePNGStream, isImageError } from '@orkestrel/image'
import { PDF_DEFAULT_LIMIT_POLICY } from './constants.js'
import { PDFError } from './errors.js'
import { createPDFDocument, createPDFPageAnalyzer, createPDFPageRenderer } from './factories.js'
import { buildPDFRasterStream, checkPDFSignal, compactPDFBytes } from './helpers.js'
import { parsePDFJobRefusal } from './parsers.js'
import { isPDFByteArray } from './validators.js'

/**
 * Executes one {@link PDFJob} against an already-opened {@link PDFDocumentInterface} and answers its result or its refusal.
 *
 * @remarks
 * Centralizes render, PNG encoding, direct-JPEG scan compaction, text extraction, and profiling
 * across {@link executePDFJob} and worker caches.
 *
 * @param document - Opened PDF document instance
 * @param job - Job to execute; only its operation and options are read
 * @param signal - Optional abort signal cancelling reads, interpretation, and rasterization
 * @returns The job result, or its refusal
 * @throws {@link PDFError} With `ABORT` when aborted, or `SOURCE` when the source fails
 *
 * @example
 * ```ts
 * const doc = await createPDFDocument(bytes)
 * const outcome = await executePDFDocumentJob(doc, { operation: 'count', source: { via: 'bytes', bytes } })
 * if (!('code' in outcome) && outcome.operation === 'count') outcome.count // 1
 * ```
 */
export async function executePDFDocumentJob(
	document: PDFDocumentInterface,
	job: PDFJob<unknown>,
	signal?: AbortSignal,
): Promise<PDFJobOutcome> {
	const { operation } = job
	try {
		checkPDFSignal(signal, 'The PDF job')
		if (operation === 'count') {
			return { operation: 'count', count: document.count, version: document.version }
		}
		const index = job.index
		const page = await document.page(index, signal)
		switch (operation) {
			case 'render': {
				const raster = await createPDFPageRenderer(page, job.render).render(signal)
				return {
					operation: 'render',
					index,
					width: raster.width,
					height: raster.height,
					channels: raster.channels,
					pixels: compactPDFBytes(raster.pixels),
					peak: raster.peak,
				}
			}
			case 'png': {
				const renderer = createPDFPageRenderer(page, job.render)
				const pageLimits = page.limits ?? PDF_DEFAULT_LIMIT_POLICY
				const pixelByteBudget = Math.min(1_073_741_824, pageLimits.stream.bytes * 4)
				if (
					renderer.width > pageLimits.extent ||
					renderer.height > pageLimits.extent ||
					renderer.width * renderer.height * 3 > pixelByteBudget
				) {
					throw new PDFError(
						`Encoding PDF PNG requires ${renderer.width}x${renderer.height} pixels, exceeding the configured limit.`,
						{
							code: 'LIMIT',
							context: {
								width: renderer.width,
								height: renderer.height,
								extent: pageLimits.extent,
								budget: pixelByteBudget,
							},
						},
					)
				}
				try {
					const png = await encodePNGStream(
						renderer.width,
						renderer.height,
						buildPDFRasterStream(renderer.strips(signal)),
						signal,
					)
					return {
						operation: 'png',
						index,
						width: renderer.width,
						height: renderer.height,
						png: compactPDFBytes(png),
					}
				} catch (error) {
					if (isImageError(error)) {
						throw new PDFError(error.message, {
							code: error.code === 'ABORT' ? 'ABORT' : error.code === 'LIMIT' ? 'LIMIT' : 'FORMAT',
							...(error.context !== undefined ? { context: error.context } : {}),
							cause: error,
						})
					}
					throw error
				}
			}
			case 'scan': {
				const image = await createPDFPageRenderer(page).scan(job.scan, signal)
				return {
					operation: 'scan',
					index,
					image:
						image === undefined
							? undefined
							: image.format === 'jpeg'
								? 'pixels' in image && isPDFByteArray(image.pixels)
									? {
											...image,
											pixels: compactPDFBytes(image.pixels),
											jpeg: compactPDFBytes(image.jpeg),
										}
									: {
											...image,
											jpeg: compactPDFBytes(image.jpeg),
										}
								: { ...image, pixels: compactPDFBytes(image.pixels) },
				}
			}
			case 'text': {
				const { layout } = job
				const analyzer = createPDFPageAnalyzer(page, layout === undefined ? undefined : { layout })
				return { operation: 'text', index, text: await analyzer.text(signal) }
			}
			case 'profile': {
				const profile = await createPDFPageAnalyzer(page).profile(signal)
				return { operation: 'profile', index, profile }
			}
		}
	} catch (error) {
		const refusal = parsePDFJobRefusal(operation, error)
		if (refusal === undefined) throw error
		return refusal
	}
}

/**
 * Executes one {@link PDFJob} against a byte source and answers its result or its refusal.
 *
 * @remarks
 * Each call opens its own document, so concurrent jobs share no parser state. Every byte array in
 * the result owns its whole `ArrayBuffer` (see {@link compactPDFBytes}). A deterministic
 * {@link PDFError} (`FORMAT`, `LIMIT`, `CYCLE`, `ENCRYPTED`, `UNSUPPORTED`, or `STATE`) resolves as
 * a {@link PDFJobRefusal}; an `ABORT`, a `SOURCE`, and any other failure rejects. The caller owns
 * `source` and destroys it when the source holds a resource.
 *
 * @param job - Job to execute; only its operation and options are read, never its `source`
 * @param source - PDF byte array or random-access byte source the job reads
 * @param signal - Optional abort signal cancelling reads, interpretation, and rasterization
 * @returns The job result, or its refusal
 * @throws {@link PDFError} With `ABORT` when aborted, or `SOURCE` when the source fails
 *
 * @example
 * ```ts
 * const outcome = await executePDFJob({ operation: 'count', source: { via: 'bytes', bytes } }, bytes)
 * if (!('code' in outcome) && outcome.operation === 'count') outcome.count // 1
 * ```
 */
export async function executePDFJob(
	job: PDFJob<unknown>,
	source: PDFSourceInput,
	signal?: AbortSignal,
): Promise<PDFJobOutcome> {
	const { operation, limits } = job
	try {
		checkPDFSignal(signal, 'The PDF job')
		const document = await createPDFDocument(source, pickDefined({ limits, signal }))
		return await executePDFDocumentJob(document, job, signal)
	} catch (error) {
		const refusal = parsePDFJobRefusal(operation, error)
		if (refusal === undefined) throw error
		return refusal
	}
}

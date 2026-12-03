import type { PDFJob, PDFJobOutcome, PDFSourceInput } from './types.js'
import { createPDFDocument, createPDFPageAnalyzer, createPDFPageRenderer } from './factories.js'
import { checkPDFSignal, compactPDFBytes } from './helpers.js'
import { parsePDFJobRefusal } from './parsers.js'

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
		const document = await createPDFDocument(source, {
			...(limits === undefined ? {} : { limits }),
			...(signal === undefined ? {} : { signal }),
		})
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
				const raster = await createPDFPageRenderer(page, job.render).render(signal)
				const png = await raster.png()
				return {
					operation: 'png',
					index,
					width: raster.width,
					height: raster.height,
					png: compactPDFBytes(png),
				}
			}
			case 'scan': {
				const image = await createPDFPageRenderer(page).scan(signal)
				return {
					operation: 'scan',
					index,
					image:
						image === undefined
							? undefined
							: image.format === 'jpeg'
								? {
										...image,
										pixels: compactPDFBytes(image.pixels),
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

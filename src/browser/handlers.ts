import type { PDFJobOutcome } from '@src/core'
import type { WebWorkerPort } from '@orkestrel/worker/browser'
import type { PDFWebJob } from './types.js'
import {
	arePDFBytesEqual,
	buildPDFSourceError,
	checkPDFSignal,
	checkPDFSourcePiece,
	collectPDFJobBuffers,
	createPDFDocument,
	createPDFJobSource,
	executePDFDocumentJob,
	executePDFJob,
	hashPDFBytes,
	parsePDFJobRefusal,
	PDF_PIECE_LIMIT,
	PDF_WORKER_CACHE_LIMIT,
	PDF_WORKER_HASH_LIMIT,
	PDFDocumentCache,
} from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import { serveWebWorker } from '@orkestrel/worker/browser'
import { createPDFBlobSource } from './factories.js'
import { isPDFWebJob } from './validators.js'

/**
 * Executes one {@link PDFWebJob} in the browser: it opens the job's source and answers through {@link executePDFJob}.
 *
 * @remarks
 * A `blob` source reads its `Blob` by slices; a `bytes` or `url` source opens through
 * {@link createPDFJobSource}. A deterministic {@link PDFError} resolves as a {@link PDFJobRefusal};
 * an `ABORT`, a `SOURCE`, and any other failure rejects.
 *
 * @param job - Browser job to execute
 * @param signal - Optional abort signal cancelling the source, reads, and interpretation
 * @returns The job result, or its refusal
 * @throws {@link PDFError} With `ABORT` when aborted, or `SOURCE` when the source fails
 *
 * @example
 * ```ts
 * const outcome = await executePDFWebJob({ operation: 'count', source: { via: 'blob', blob: file } })
 * ```
 */
export async function executePDFWebJob(
	job: PDFWebJob,
	signal?: AbortSignal,
): Promise<PDFJobOutcome> {
	const { operation } = job
	try {
		checkPDFSignal(signal, 'The browser PDF job')
		const jobSource = job.source
		const source =
			jobSource.via === 'blob'
				? createPDFBlobSource(
						jobSource.blob,
						jobSource.piece === undefined ? undefined : { piece: jobSource.piece },
					)
				: await createPDFJobSource(jobSource, signal === undefined ? undefined : { signal })
		return await executePDFJob({ ...job, source: jobSource }, source, signal)
	} catch (error) {
		const refusal = parsePDFJobRefusal(operation, error)
		if (refusal === undefined) throw error
		return refusal
	}
}

/**
 * Registers the PDF job handler inside a module Web Worker, the worker-side half of {@link createPDFWebWorker}.
 *
 * @remarks
 * Holds a bounded LRU {@link PDFDocumentCache} (`PDF_WORKER_CACHE_LIMIT` entries) for `bytes`
 * sources and `Blob` sources within `PDF_WORKER_HASH_LIMIT` (keyed on full-content hashes and
 * verified by exact byte comparison), delegating larger `Blob` and `url` sources directly so slice
 * reads remain bounded. Each reply transfers the buffers {@link collectPDFJobBuffers} names instead
 * of copying them. On a page's main thread, outside a worker scope, it registers nothing unless a
 * `port` is passed.
 *
 * @param port - Optional message port to serve instead of the worker's global scope
 *
 * @example
 * ```ts
 * // pdf.worker.js
 * import { servePDFWebWorker } from '@orkestrel/pdf/browser'
 *
 * servePDFWebWorker()
 * ```
 */
export function servePDFWebWorker(port?: WebWorkerPort): void {
	const cache = new PDFDocumentCache(PDF_WORKER_CACHE_LIMIT)
	serveWebWorker<PDFWebJob, PDFJobOutcome>({
		input: isPDFWebJob,
		handler: async (job, { signal }) => {
			const { operation, limits } = job
			const jobSource = job.source
			if (jobSource.via === 'url') {
				return executePDFWebJob(job, signal)
			}
			try {
				checkPDFSignal(signal, 'The browser PDF job')
				const limitsKey = limits === undefined ? '' : JSON.stringify(limits)
				if (jobSource.via === 'blob') {
					const piece = jobSource.piece ?? PDF_PIECE_LIMIT
					checkPDFSourcePiece(piece, 'A blob source')
					if (jobSource.blob.size > PDF_WORKER_HASH_LIMIT) {
						return await executePDFWebJob(job, signal)
					}
				}
				const sourceBytes =
					jobSource.via === 'blob'
						? new Uint8Array(
								await jobSource.blob.arrayBuffer().catch((error: unknown) => {
									throw buildPDFSourceError(error, 'The Blob could not be read.', signal)
								}),
							)
						: jobSource.bytes
				checkPDFSignal(signal, 'The browser PDF job')
				const blobKeyPrefix =
					jobSource.via === 'blob'
						? `blob:${jobSource.blob.size}:${jobSource.blob.type}:${'name' in jobSource.blob && typeof jobSource.blob.name === 'string' ? jobSource.blob.name : ''}:${'lastModified' in jobSource.blob && typeof jobSource.blob.lastModified === 'number' ? jobSource.blob.lastModified : ''}:${jobSource.piece ?? PDF_PIECE_LIMIT}`
						: `bytes:${sourceBytes.length}`
				const key = `${blobKeyPrefix}:${hashPDFBytes(sourceBytes)}:${limitsKey}`
				const lease = await cache.acquire(key, {
					open: async () => {
						const copiedBytes = new Uint8Array(sourceBytes)
						const openedDoc = await createPDFDocument(copiedBytes, pickDefined({ limits, signal }))
						return { document: openedDoc, bytes: copiedBytes }
					},
					match: (entry) => entry.bytes !== undefined && arePDFBytesEqual(entry.bytes, sourceBytes),
				})
				try {
					return await executePDFDocumentJob(lease.document, job, signal)
				} finally {
					await lease.release()
				}
			} catch (error) {
				const refusal = parsePDFJobRefusal(operation, error)
				if (refusal === undefined) throw error
				return refusal
			}
		},
		transfer: collectPDFJobBuffers,
		...(port === undefined ? {} : { port }),
	})
}

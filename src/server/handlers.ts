import type { PDFJobOutcome } from '@src/core'
import type { PDFNodeJob } from './types.js'
import {
	arePDFBytesEqual,
	buildPDFSourceError,
	checkPDFSignal,
	createPDFDocument,
	createPDFJobSource,
	executePDFDocumentJob,
	hashPDFBytes,
	parsePDFJobRefusal,
	PDF_PIECE_LIMIT,
	PDF_WORKER_CACHE_LIMIT,
	PDFDocumentCache,
	PDFError,
	quotePDFFaultText,
} from '@src/core'
import { pickDefined } from '@orkestrel/contract'
import { serveWorker } from '@orkestrel/worker/server'
import { stat } from 'node:fs/promises'
import { createPDFFileSource } from './factories.js'
import { inflatePDFNative } from './helpers.js'
import { isPDFNodeJob } from './validators.js'

/**
 * Executes one {@link PDFNodeJob} in Node: it opens the job's source and answers through {@link executePDFJob}.
 *
 * @remarks
 * A `path` source opens a {@link PDFFileSource} and destroys it after the job settles, whether it
 * answers, refuses, aborts, or fails. A `bytes` or `url` source opens through
 * {@link createPDFJobSource}. Every source inflates compressed streams through {@link inflatePDFNative}. A
 * deterministic {@link PDFError} resolves as a {@link PDFJobRefusal}; an `ABORT`, a `SOURCE`, and
 * any other failure rejects. A `path` reads any file the process can read, so check a path from an
 * untrusted caller before it reaches a job.
 *
 * @param job - Node job to execute
 * @param signal - Optional abort signal cancelling the source, reads, and interpretation
 * @returns The job result, or its refusal
 * @throws {@link PDFError} With `ABORT` when aborted, or `SOURCE` when the source fails
 *
 * @example
 * ```ts
 * const outcome = await executePDFNodeJob({ operation: 'count', source: { via: 'path', path: 'document.pdf' } })
 * ```
 */
export async function executePDFNodeJob(
	job: PDFNodeJob,
	signal?: AbortSignal,
): Promise<PDFJobOutcome> {
	const { operation } = job
	try {
		checkPDFSignal(signal, 'The Node PDF job')
		const jobSource = job.source
		if (jobSource.via !== 'path') {
			const opened = await createPDFJobSource(
				jobSource,
				signal === undefined ? undefined : { signal },
			)
			const document = await createPDFDocument(opened, {
				...pickDefined({ limits: job.limits, signal }),
				inflate: inflatePDFNative,
			})
			return await executePDFDocumentJob(document, job, signal)
		}
		const source = await createPDFFileSource(
			jobSource.path,
			pickDefined({ piece: jobSource.piece, signal }),
		)
		try {
			const document = await createPDFDocument(source, {
				...pickDefined({ limits: job.limits, signal }),
				inflate: inflatePDFNative,
			})
			return await executePDFDocumentJob(document, job, signal)
		} finally {
			await source.destroy()
		}
	} catch (error) {
		const refusal = parsePDFJobRefusal(operation, error)
		if (refusal === undefined) throw error
		return refusal
	}
}

/**
 * Registers the PDF job handler inside a worker thread, the thread-side half of {@link createPDFNodeWorker}.
 *
 * @remarks
 * Holds a bounded LRU {@link PDFDocumentCache} (`PDF_WORKER_CACHE_LIMIT` entries) keyed by path,
 * byte length, `mtimeMs`, piece cap, and limits (an in-place same-size rewrite preserving `mtimeMs`
 * falls outside path-stat invalidation). Sequential jobs on one document share parsed trailers and
 * object streams while evicted or stale `PDFFileSource` handles close once active leases settle, and
 * remaining resident descriptors close on OS thread termination when `@orkestrel/worker` destroys
 * the worker. On the main thread it registers nothing.
 *
 * @example
 * ```ts
 * // pdf.worker.js
 * import { servePDFNodeWorker } from '@orkestrel/pdf/server'
 *
 * servePDFNodeWorker()
 * ```
 */
export function servePDFNodeWorker(): void {
	const cache = new PDFDocumentCache(PDF_WORKER_CACHE_LIMIT)
	serveWorker<PDFNodeJob, PDFJobOutcome>({
		input: isPDFNodeJob,
		handler: async (job, { signal }) => {
			const { operation, limits } = job
			const jobSource = job.source
			if (jobSource.via === 'url') {
				return executePDFNodeJob(job, signal)
			}
			try {
				checkPDFSignal(signal, 'The Node PDF job')
				const limitsKey = limits === undefined ? '' : JSON.stringify(limits)
				if (jobSource.via === 'path') {
					const stats = await stat(jobSource.path).catch(async (error: unknown) => {
						await cache.evict(jobSource.path)
						throw buildPDFSourceError(
							error,
							`The file ${quotePDFFaultText(String(jobSource.path))} cannot be inspected.`,
							signal,
						)
					})
					checkPDFSignal(signal, 'The Node PDF job')
					if (!stats.isFile()) {
						await cache.evict(jobSource.path)
						throw new PDFError(
							`The path ${quotePDFFaultText(String(jobSource.path))} is not a regular file.`,
							{ code: 'SOURCE', context: { path: String(jobSource.path) } },
						)
					}
					const key = `path:${jobSource.path}:${stats.size}:${stats.mtimeMs}:${jobSource.piece ?? PDF_PIECE_LIMIT}:${limitsKey}`
					const lease = await cache.acquire(key, {
						stale: jobSource.path,
						open: async () => {
							const openedSource = await createPDFFileSource(
								jobSource.path,
								pickDefined({ piece: jobSource.piece, signal }),
							)
							try {
								const openedDoc = await createPDFDocument(openedSource, {
									...pickDefined({ limits, signal }),
									inflate: inflatePDFNative,
								})
								return {
									document: openedDoc,
									path: jobSource.path,
									destroy: () => openedSource.destroy(),
								}
							} catch (error) {
								await openedSource.destroy().catch(() => undefined)
								throw error
							}
						},
					})
					try {
						return await executePDFDocumentJob(lease.document, job, signal)
					} finally {
						await lease.release()
					}
				}
				const bytes = jobSource.bytes
				const key = `bytes:${bytes.length}:${hashPDFBytes(bytes)}:${limitsKey}`
				const lease = await cache.acquire(key, {
					open: async () => {
						const copiedBytes = new Uint8Array(bytes)
						const openedDoc = await createPDFDocument(copiedBytes, {
							...pickDefined({ limits, signal }),
							inflate: inflatePDFNative,
						})
						return { document: openedDoc, bytes: copiedBytes }
					},
					match: (entry) => entry.bytes !== undefined && arePDFBytesEqual(entry.bytes, bytes),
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
	})
}

import type { PDFJobOutcome } from '@src/core'
import type { QueueInterface } from '@orkestrel/queue'
import type { PDFBlobSourceOptions, PDFWebJob, PDFWebWorkerOptions } from './types.js'
import { isPDFJobOutcome } from '@src/core'
import { createWebWorker } from '@orkestrel/worker/browser'
import { PDF_WEB_WORKER_GRACE } from './constants.js'
import { PDFBlobSource } from './sources/PDFBlobSource.js'
import { isPDFWebJob } from './validators.js'

/**
 * Creates a {@link PDFBlobSource} over a browser `Blob`, `File`, or OPFS file object.
 *
 * @param blob - Backing `Blob` or `File`
 * @param options - Optional slice piece size configuration
 * @returns Random-access browser PDF byte source
 *
 * @example
 * ```ts
 * const source = createPDFBlobSource(new Blob([bytes]))
 * source.size // bytes.length
 * ```
 */
export function createPDFBlobSource(blob: Blob, options?: PDFBlobSourceOptions): PDFBlobSource {
	return new PDFBlobSource(blob, options)
}

/**
 * Creates a queued pool of module Web Workers that run {@link PDFWebJob}s off the main thread.
 *
 * @remarks
 * Each job and each reply crosses the worker boundary through the {@link isPDFWebJob} and
 * {@link isPDFJobOutcome} guards. A job's bytes are copied, never transferred, so one caller
 * `Uint8Array` can feed concurrent jobs intact. An aborted or timed-out job terminates its worker
 * when it does not answer within `grace`. Default `grace`: {@link PDF_WEB_WORKER_GRACE}.
 *
 * @param options - Worker script, concurrency, retries, timeout, grace, and queue hooks
 * @returns A queue whose `enqueue` resolves each job's result or refusal
 *
 * @example
 * ```ts
 * const worker = createPDFWebWorker({ script: new URL('./pdf.worker.js', import.meta.url), concurrency: 2 })
 * const outcome = await worker.enqueue({ operation: 'png', source: { via: 'bytes', bytes }, index: 0 })
 * await worker.destroy()
 * ```
 */
export function createPDFWebWorker(
	options: PDFWebWorkerOptions,
): QueueInterface<PDFWebJob, PDFJobOutcome> {
	return createWebWorker<PDFWebJob, PDFJobOutcome>({
		...options,
		input: isPDFWebJob,
		result: isPDFJobOutcome,
		grace: options.grace ?? PDF_WEB_WORKER_GRACE,
	})
}

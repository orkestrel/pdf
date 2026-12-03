import type { PDFJobOutcome } from '@src/core'
import type { WebWorkerPort } from '@orkestrel/worker/browser'
import type { PDFWebJob } from './types.js'
import {
	checkPDFSignal,
	collectPDFJobBuffers,
	createPDFJobSource,
	executePDFJob,
	parsePDFJobRefusal,
} from '@src/core'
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
 * Each job opens its own document, and each reply transfers the buffers
 * {@link collectPDFJobBuffers} names instead of copying them. On a page's main thread, outside a
 * worker scope, it registers nothing unless a `port` is passed.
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
	serveWebWorker<PDFWebJob, PDFJobOutcome>({
		input: isPDFWebJob,
		handler: (job, { signal }) => executePDFWebJob(job, signal),
		transfer: collectPDFJobBuffers,
		...(port === undefined ? {} : { port }),
	})
}

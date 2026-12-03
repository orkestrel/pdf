import type { PDFJobOutcome } from '@src/core'
import type { PDFNodeJob } from './types.js'
import { checkPDFSignal, createPDFJobSource, executePDFJob, toPDFJobRefusal } from '@src/core'
import { serveWorker } from '@orkestrel/worker/server'
import { createPDFFileSource } from './factories.js'
import { isPDFNodeJob } from './validators.js'

/**
 * Executes one {@link PDFNodeJob} in Node: it opens the job's source and answers through {@link executePDFJob}.
 *
 * @remarks
 * A `path` source opens a {@link PDFFileSource} and destroys it after the job settles, whether it
 * answers, refuses, aborts, or fails. A `bytes` or `url` source opens through
 * {@link createPDFJobSource}. A deterministic {@link PDFError} resolves as a {@link PDFJobRefusal};
 * an `ABORT`, a `SOURCE`, and any other failure rejects. A `path` reads any file the process can
 * read, so check a path from an untrusted caller before it reaches a job.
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
	try {
		checkPDFSignal(signal, 'The Node PDF job')
		if (job.source.via !== 'path') {
			return await executePDFJob(job, await createPDFJobSource(job.source, signal), signal)
		}
		const source = await createPDFFileSource(job.source.path, {
			...(job.source.piece === undefined ? {} : { piece: job.source.piece }),
			...(signal === undefined ? {} : { signal }),
		})
		try {
			return await executePDFJob(job, source, signal)
		} finally {
			await source.destroy()
		}
	} catch (error) {
		const refusal = toPDFJobRefusal(job.operation, error)
		if (refusal === undefined) throw error
		return refusal
	}
}

/**
 * Registers the PDF job handler inside a worker thread, the thread-side half of {@link createPDFNodeWorker}.
 *
 * @remarks
 * Each job opens its own document, and a `path` job closes its file descriptor when it settles. On
 * the main thread it registers nothing.
 *
 * @example
 * ```ts
 * // pdf.worker.ts
 * import { servePDFNodeWorker } from '@orkestrel/pdf/server'
 *
 * servePDFNodeWorker()
 * ```
 */
export function servePDFNodeWorker(): void {
	serveWorker<PDFNodeJob, PDFJobOutcome>({
		input: isPDFNodeJob,
		handler: (job, { signal }) => executePDFNodeJob(job, signal),
	})
}

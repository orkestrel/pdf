import type { PDFJobOutcome } from '@src/core'
import type { PDFNodeJob } from './types.js'
import { checkPDFSignal, createPDFJobSource, executePDFJob, parsePDFJobRefusal } from '@src/core'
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
	const { operation } = job
	try {
		checkPDFSignal(signal, 'The Node PDF job')
		const jobSource = job.source
		if (jobSource.via !== 'path') {
			const opened = await createPDFJobSource(
				jobSource,
				signal === undefined ? undefined : { signal },
			)
			return await executePDFJob({ ...job, source: jobSource }, opened, signal)
		}
		const source = await createPDFFileSource(jobSource.path, {
			...(jobSource.piece === undefined ? {} : { piece: jobSource.piece }),
			...(signal === undefined ? {} : { signal }),
		})
		try {
			return await executePDFJob({ ...job, source: jobSource }, source, signal)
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
 * Each job opens its own document, and a `path` job closes its file descriptor when it settles. On
 * the main thread it registers nothing.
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
	serveWorker<PDFNodeJob, PDFJobOutcome>({
		input: isPDFNodeJob,
		handler: (job, { signal }) => executePDFNodeJob(job, signal),
	})
}

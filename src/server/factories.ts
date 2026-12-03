import type { PDFJobOutcome } from '@src/core'
import type { QueueInterface } from '@orkestrel/queue'
import type { PDFFileSourceInput, PDFNodeJob, PDFNodeWorkerOptions } from './types.js'
import {
	buildPDFSourceError,
	checkPDFSignal,
	isPDFJobOutcome,
	PDFError,
	quotePDFFaultText,
} from '@src/core'
import { createNodeWorker } from '@orkestrel/worker/server'
import { open } from 'node:fs/promises'
import { PDF_NODE_WORKER_GRACE } from './constants.js'
import { PDFFileSource } from './sources/PDFFileSource.js'
import { isPDFNodeJob } from './validators.js'

/**
 * Opens a local PDF file handle for random-access positioned reads without loading the file into memory.
 *
 * @param path - Local filesystem path or `file:` URL
 * @param options - Optional piece size, custom `open` function, and abort signal
 * @returns Opened {@link PDFFileSource} whose {@link PDFFileSource.destroy} releases the descriptor
 * @throws {@link PDFError} With `SOURCE` when the path is unreadable or not a regular file, or `ABORT` when aborted
 *
 * @example
 * ```ts
 * const source = await createPDFFileSource('document.pdf')
 * const document = await createPDFDocument(source)
 * await source.destroy()
 * ```
 */
export async function createPDFFileSource(
	path: string | URL,
	options?: PDFFileSourceInput,
): Promise<PDFFileSource> {
	const signal = options?.signal
	checkPDFSignal(signal, 'Opening the file source')
	const opener = options?.open ?? open
	const handle = await opener(path, 'r').catch((error: unknown) => {
		throw buildPDFSourceError(
			error,
			`The file ${quotePDFFaultText(String(path))} cannot be opened.`,
			signal,
		)
	})
	try {
		checkPDFSignal(signal, 'Opening the file source')
		const stats = await handle.stat().catch((error: unknown) => {
			throw buildPDFSourceError(
				error,
				`The file ${quotePDFFaultText(String(path))} cannot be inspected.`,
				signal,
			)
		})
		checkPDFSignal(signal, 'Opening the file source')
		if (!stats.isFile()) {
			throw new PDFError(`The path ${quotePDFFaultText(String(path))} is not a regular file.`, {
				code: 'SOURCE',
				context: { path: String(path) },
			})
		}
		return new PDFFileSource(handle, {
			size: stats.size,
			...(options?.piece !== undefined ? { piece: options.piece } : {}),
		})
	} catch (error) {
		await handle.close().catch(() => undefined)
		throw error
	}
}

/**
 * Creates a queued pool of `node:worker_threads` threads that run {@link PDFNodeJob}s off the main thread.
 *
 * @remarks
 * Each job and each reply crosses the thread boundary through the {@link isPDFNodeJob} and
 * {@link isPDFJobOutcome} guards. An aborted or timed-out job terminates its thread when it does
 * not answer within `grace`. Default `grace`: {@link PDF_NODE_WORKER_GRACE}.
 *
 * @param options - Worker script, concurrency, retries, timeout, grace, and queue hooks
 * @returns A queue whose `enqueue` resolves each job's result or refusal
 *
 * @example
 * ```ts
 * const worker = createPDFNodeWorker({ script: new URL('./pdf.worker.js', import.meta.url), concurrency: 4 })
 * const outcome = await worker.enqueue({ operation: 'text', source: { via: 'path', path: 'document.pdf' }, index: 0 })
 * await worker.destroy()
 * ```
 */
export function createPDFNodeWorker(
	options: PDFNodeWorkerOptions,
): QueueInterface<PDFNodeJob, PDFJobOutcome> {
	return createNodeWorker<PDFNodeJob, PDFJobOutcome>({
		...options,
		input: isPDFNodeJob,
		result: isPDFJobOutcome,
		grace: options.grace ?? PDF_NODE_WORKER_GRACE,
	})
}

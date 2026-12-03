import { isPDFJobRefusal, isPDFJobResult, renderPDFText } from '@src/core'
import { createPDFFileSource, createPDFNodeWorker, PDFFileSource } from '@src/server'
import { createTeardown } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { buildEncryptedPDF, buildScannedPDF, buildSimpleBlankPDF } from '../../setup.js'

const teardown = createTeardown()

describe('createPDFFileSource', () => {
	it('opens a local file whose descriptor destroy releases', async () => {
		const scratch = createScratch({ prefix: 'pdf-file-factory-' })
		try {
			const path = join(scratch.path, 'document.pdf')
			writeFileSync(path, buildSimpleBlankPDF())
			const source = await createPDFFileSource(path, { piece: 16 })
			expect(source).toBeInstanceOf(PDFFileSource)
			expect(new TextDecoder().decode(await source.read(0, 5))).toBe('%PDF-')
			await source.destroy()
			expect(source.destroyed).toBe(true)
			rmSync(path)
			expect(existsSync(path)).toBe(false)
		} finally {
			scratch.destroy()
		}
	})
})

describe('createPDFNodeWorker', { timeout: 60_000 }, () => {
	const scratch = createScratch({ prefix: 'pdf-node-worker-' })
	const path = join(scratch.path, 'scanned.pdf')
	writeFileSync(path, buildScannedPDF())

	afterEach(() => teardown.destroy())
	afterAll(() => scratch.destroy())

	it('runs path and bytes jobs in parallel on real worker threads', async () => {
		const worker = createPDFNodeWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
			concurrency: 2,
		})
		teardown.add(() => worker.destroy())

		const bytes = buildSimpleBlankPDF()
		const outcomes = await Promise.all([
			worker.enqueue({ operation: 'scan', source: { via: 'path', path }, index: 0 }),
			worker.enqueue({ operation: 'text', source: { via: 'bytes', bytes }, index: 0 }),
			worker.enqueue({
				operation: 'png',
				source: { via: 'path', path, piece: 32 },
				index: 1,
				render: { width: 8, height: 8 },
			}),
		])
		expect(outcomes.every((outcome) => isPDFJobResult(outcome))).toBe(true)
		const [scan, text, png] = outcomes
		expect(scan).toMatchObject({
			operation: 'scan',
			index: 0,
			image: { encoding: 'jpeg', width: 8 },
		})
		if (text.operation !== 'text' || 'code' in text) throw new Error('expected text')
		expect(renderPDFText(text.text)).toBe('HELLO-PDF')
		expect(png).toMatchObject({ operation: 'png', index: 1, width: 8, height: 8 })
		expect(bytes).toEqual(buildSimpleBlankPDF())
	})

	it('resolves an encrypted document as an ENCRYPTED refusal value', async () => {
		const worker = createPDFNodeWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
		})
		teardown.add(() => worker.destroy())

		const outcome = await worker.enqueue({
			operation: 'count',
			source: { via: 'bytes', bytes: buildEncryptedPDF() },
		})
		expect(isPDFJobRefusal(outcome)).toBe(true)
		expect(outcome).toMatchObject({ operation: 'count', code: 'ENCRYPTED' })
	})

	it('rejects a job aborted in flight with its reason and serves the next job', async () => {
		const started = Promise.withResolvers<void>()
		const worker = createPDFNodeWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
			concurrency: 1,
			on: { start: () => started.resolve() },
		})
		teardown.add(() => worker.destroy())

		const source = { via: 'bytes', bytes: buildSimpleBlankPDF() } as const
		const controller = new AbortController()
		const pending = worker.enqueue(
			{ operation: 'render', source, index: 0, render: { width: 1500, height: 1500, rows: 1 } },
			{ signal: controller.signal },
		)
		await started.promise
		controller.abort(new Error('cancelled by test'))
		await expect(pending).rejects.toThrow('cancelled by test')
		await expect(worker.enqueue({ operation: 'count', source })).resolves.toEqual({
			operation: 'count',
			count: 1,
			version: '1.4',
		})
	})

	it('refuses a job its input guard rejects and destroys without spawning', async () => {
		const worker = createPDFNodeWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
		})
		await expect(
			worker.enqueue({ operation: 'count', source: { via: 'path', path: '' } }),
		).rejects.toThrow('input guard')
		expect(worker.active).toBe(0)
		await expect(worker.destroy()).resolves.toBeUndefined()
	})
})

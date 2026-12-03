import { isPDFJobRefusal, isPDFJobResult, renderPDFText } from '@src/core'
import { createPDFBlobSource, createPDFWebWorker, PDFBlobSource } from '@src/browser'
import { createTeardown } from '@orkestrel/test'
import { afterEach, describe, expect, it } from 'vitest'
import { buildEncryptedPDF, buildScannedPDF, buildSimpleBlankPDF } from '../../setup.js'

const teardown = createTeardown()

describe('createPDFBlobSource', () => {
	it('creates a slice-reading source the size of its Blob', async () => {
		const bytes = buildSimpleBlankPDF()
		const source = createPDFBlobSource(new Blob([bytes]), { piece: 16 })
		expect(source).toBeInstanceOf(PDFBlobSource)
		expect(source.size).toBe(bytes.length)
		expect(new TextDecoder().decode(await source.read(0, 5))).toBe('%PDF-')
	})
})

describe('createPDFWebWorker', { timeout: 30_000 }, () => {
	afterEach(() => teardown.destroy())

	it('renders several pages concurrently over one shared byte array without neutering it', async () => {
		const bytes = buildScannedPDF()
		const copy = bytes.slice()
		const source = { via: 'bytes', bytes } as const
		const worker = createPDFWebWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
			concurrency: 2,
		})
		teardown.add(() => worker.destroy())

		const outcomes = await Promise.all([
			worker.enqueue({ operation: 'render', source, index: 0, render: { width: 16, height: 16 } }),
			worker.enqueue({ operation: 'render', source, index: 1, render: { width: 16, height: 16 } }),
			worker.enqueue({ operation: 'count', source }),
		])

		expect(bytes.byteLength).toBe(copy.byteLength)
		expect(bytes).toEqual(copy)
		expect(outcomes.map((outcome) => outcome.operation)).toEqual(['render', 'render', 'count'])
		expect(outcomes.every((outcome) => isPDFJobResult(outcome))).toBe(true)
		const [first, second, count] = outcomes
		if (first.operation !== 'render' || 'code' in first) throw new Error('expected a raster')
		if (second.operation !== 'render' || 'code' in second) throw new Error('expected a raster')
		expect(first).toMatchObject({ index: 0, width: 16, height: 16, channels: 3 })
		expect(second).toMatchObject({ index: 1, width: 16, height: 16, channels: 3 })
		expect(first.pixels.length).toBe(16 * 16 * 3)
		expect(first.pixels.buffer.byteLength).toBe(first.pixels.byteLength)
		expect(second.pixels.buffer.byteLength).toBe(second.pixels.byteLength)
		expect(count).toEqual({ operation: 'count', count: 2, version: '1.4' })
	})

	it('answers a blob job from a Blob read by slices', async () => {
		const worker = createPDFWebWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
		})
		teardown.add(() => worker.destroy())

		const blob = new Blob([buildSimpleBlankPDF()])
		const outcome = await worker.enqueue({
			operation: 'text',
			source: { via: 'blob', blob, piece: 64 },
			index: 0,
		})
		if (outcome.operation !== 'text' || 'code' in outcome) throw new Error('expected text')
		expect(renderPDFText(outcome.text)).toBe('HELLO-PDF')
	})

	it('resolves an encrypted document as an ENCRYPTED refusal value', async () => {
		const worker = createPDFWebWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
		})
		teardown.add(() => worker.destroy())

		const outcome = await worker.enqueue({
			operation: 'png',
			source: { via: 'bytes', bytes: buildEncryptedPDF() },
			index: 0,
		})
		expect(isPDFJobRefusal(outcome)).toBe(true)
		expect(outcome).toMatchObject({ operation: 'png', code: 'ENCRYPTED' })
	})

	it('rejects a job aborted in flight with its reason and serves the next job', async () => {
		const started = Promise.withResolvers<void>()
		const worker = createPDFWebWorker({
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

	it('terminates a worker at once under a zero grace and serves the next job', async () => {
		const started = Promise.withResolvers<void>()
		const worker = createPDFWebWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
			concurrency: 1,
			grace: 0,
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
		controller.abort(new Error('terminated by test'))
		await expect(pending).rejects.toThrow('terminated by test')

		await expect(worker.enqueue({ operation: 'count', source })).resolves.toMatchObject({
			count: 1,
		})
	})

	it('rejects a job that outlives its timeout', async () => {
		const worker = createPDFWebWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
			timeout: 1,
		})
		teardown.add(() => worker.destroy())

		await expect(
			worker.enqueue({
				operation: 'render',
				source: { via: 'bytes', bytes: buildSimpleBlankPDF() },
				index: 0,
				render: { width: 1500, height: 1500, rows: 1 },
			}),
		).rejects.toThrow('timed out')
	})

	it('refuses a job its input guard rejects before posting it', async () => {
		const worker = createPDFWebWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
		})
		teardown.add(() => worker.destroy())

		await expect(
			worker.enqueue({
				operation: 'text',
				source: { via: 'bytes', bytes: buildSimpleBlankPDF() },
				index: -1,
			}),
		).rejects.toThrow('input guard')
	})
})

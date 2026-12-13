import { isPDFJobRefusal, isPDFJobResult, renderPDFText } from '@src/core'
import { createPDFFileSource, createPDFNodeWorker, PDFFileSource } from '@src/server'
import { createTeardown } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildEncryptedPDF,
	buildPDFStreamObject,
	buildScannedPDF,
	buildSimpleBlankPDF,
	deflateZlibWeb,
	encodeASCIIBytes,
} from '../../setup.js'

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
			image: { format: 'jpeg', width: 8 },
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

	it('uses native inflate for FlateDecode streams, enforces bomb limits, and supports scan decoded false', async () => {
		const compressed = await deflateZlibWeb(
			encodeASCIIBytes('BT /F1 18 Tf 72 700 Td (NATIVE-WORKER) Tj ET'),
		)
		const flatePdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', compressed),
				{ id: 5, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
			],
			1,
		)
		const bomb = await deflateZlibWeb(new Uint8Array(256 * 1024))
		const bombPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', bomb),
			],
			1,
		)
		const worker = createPDFNodeWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
			concurrency: 2,
		})
		teardown.add(() => worker.destroy())

		const [textOutcome, bombOutcome, skippedScan] = await Promise.all([
			worker.enqueue({ operation: 'text', source: { via: 'bytes', bytes: flatePdf }, index: 0 }),
			worker.enqueue({
				operation: 'text',
				source: { via: 'bytes', bytes: bombPdf },
				index: 0,
				limits: { stream: { bytes: 16_384 } },
			}),
			worker.enqueue({
				operation: 'scan',
				source: { via: 'path', path },
				index: 0,
				scan: { decoded: false },
			}),
		])
		if (textOutcome.operation !== 'text' || 'code' in textOutcome) {
			throw new Error('expected text outcome')
		}
		expect(renderPDFText(textOutcome.text)).toBe('NATIVE-WORKER')
		expect(isPDFJobRefusal(bombOutcome)).toBe(true)
		expect(bombOutcome).toMatchObject({ operation: 'text', code: 'LIMIT' })
		if (skippedScan.operation !== 'scan' || 'code' in skippedScan) {
			throw new Error('expected scan outcome')
		}
		expect(skippedScan.image?.format).toBe('jpeg')
		expect(skippedScan.image !== undefined && 'pixels' in skippedScan.image).toBe(false)
		expect(isPDFJobResult(skippedScan)).toBe(true)
	})

	it('evicts LRU document cache entries past capacity and invalidates modified files safely', async () => {
		const docPaths = [0, 1, 2, 3, 4].map((idx) => {
			const filePath = join(scratch.path, `lru-${idx}.pdf`)
			writeFileSync(
				filePath,
				buildClassicPDF(
					[
						{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
						{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
						{
							id: 3,
							body: encodeASCIIBytes(
								'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
							),
						},
						{
							id: 4,
							body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
						},
						buildPDFStreamObject(
							5,
							'',
							encodeASCIIBytes(`BT /F1 18 Tf 72 700 Td (LRU-DOC-${idx}) Tj ET`),
						),
					],
					1,
				),
			)
			return filePath
		})
		const worker = createPDFNodeWorker({
			script: new URL('./fixtures/pdfWorker.ts', import.meta.url),
			concurrency: 1,
		})
		teardown.add(() => worker.destroy())

		for (let idx = 0; idx < docPaths.length; idx += 1) {
			const outcome = await worker.enqueue({
				operation: 'text',
				source: { via: 'path', path: docPaths[idx] ?? '' },
				index: 0,
			})
			expect(outcome).toMatchObject({
				operation: 'text',
				index: 0,
				text: { blocks: [{ lines: [`LRU-DOC-${idx}`] }] },
			})
		}

		// Rewrite doc 0 with different size and text, verifying cache invalidates and reads fresh bytes.
		writeFileSync(
			docPaths[0] ?? '',
			buildClassicPDF(
				[
					{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
					{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
					{
						id: 3,
						body: encodeASCIIBytes(
							'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
						),
					},
					{
						id: 4,
						body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
					},
					buildPDFStreamObject(
						5,
						'',
						encodeASCIIBytes('BT /F1 18 Tf 72 700 Td (LRU-DOC-0-REWRITTEN) Tj ET'),
					),
				],
				1,
			),
		)
		const refreshed = await worker.enqueue({
			operation: 'text',
			source: { via: 'path', path: docPaths[0] ?? '' },
			index: 0,
		})
		expect(refreshed).toMatchObject({
			operation: 'text',
			index: 0,
			text: { blocks: [{ lines: ['LRU-DOC-0-REWRITTEN'] }] },
		})

		await worker.destroy()
		for (const filePath of docPaths) {
			rmSync(filePath)
			expect(existsSync(filePath)).toBe(false)
		}
	})
})

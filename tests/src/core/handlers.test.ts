import type { PDFJob } from '@src/core'
import {
	collectPDFJobBuffers,
	executePDFJob,
	isPDFJobOutcome,
	isPDFJobRefusal,
	isPDFJobResult,
	PDFError,
	renderPDFText,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildCyclicPagesPDF,
	buildCyclicPrevPDF,
	buildEncryptedPDF,
	buildScannedPDF,
	buildSimpleBlankPDF,
	buildUnsupportedFilterPDF,
	createFailingSource,
} from '../../setup.js'

describe('executePDFJob', () => {
	const bytes = buildSimpleBlankPDF()
	const source = { via: 'bytes', bytes } as const

	it('counts the pages and reads the header version of a document', async () => {
		const outcome = await executePDFJob({ operation: 'count', source }, bytes)
		expect(outcome).toEqual({ operation: 'count', count: 1, version: '1.4' })
		expect(isPDFJobResult(outcome)).toBe(true)
		expect(collectPDFJobBuffers(outcome)).toEqual([])
	})

	it('renders a page into a compact RGB24 raster with its peak strip size', async () => {
		const outcome = await executePDFJob(
			{ operation: 'render', source, index: 0, render: { width: 64, height: 64, rows: 16 } },
			bytes,
		)
		if (outcome.operation !== 'render') throw new Error('expected a render outcome')
		if ('code' in outcome) throw new Error(`unexpected refusal: ${outcome.message}`)
		expect(outcome).toMatchObject({ index: 0, width: 64, height: 64, channels: 3, peak: 3072 })
		expect(outcome.pixels.length).toBe(64 * 64 * 3)
		expect(outcome.pixels.byteOffset).toBe(0)
		expect(outcome.pixels.buffer.byteLength).toBe(outcome.pixels.byteLength)
		expect(collectPDFJobBuffers(outcome)).toEqual([outcome.pixels.buffer])
		expect(isPDFJobResult(outcome)).toBe(true)
	})

	it('encodes a page as a PNG whose buffer the result owns whole', async () => {
		const outcome = await executePDFJob(
			{ operation: 'png', source, index: 0, render: { width: 32, height: 16 } },
			bytes,
		)
		if (outcome.operation !== 'png') throw new Error('expected a png outcome')
		if ('code' in outcome) throw new Error(`unexpected refusal: ${outcome.message}`)
		expect(outcome).toMatchObject({ index: 0, width: 32, height: 16 })
		expect(outcome.png.slice(0, 4)).toEqual(Uint8Array.of(137, 80, 78, 71))
		expect(outcome.png.buffer.byteLength).toBe(outcome.png.byteLength)
		expect(collectPDFJobBuffers(outcome)).toEqual([outcome.png.buffer])
		// Oversized PNG job resolves cleanly as a LIMIT PDFJobRefusal instead of throwing RangeError.
		const refused = await executePDFJob(
			{ operation: 'png', source, index: 0, render: { width: 30_000, height: 30_000 } },
			bytes,
		)
		expect(refused).toMatchObject({ operation: 'png', code: 'LIMIT' })
		expect(isPDFJobRefusal(refused)).toBe(true)
	})

	it('scans the JPEG of a scanned page and answers undefined for a vector page', async () => {
		const scanned = buildScannedPDF()
		const job = { operation: 'scan', source: { via: 'bytes', bytes: scanned }, index: 0 } as const
		const outcome = await executePDFJob(job, scanned)
		if (outcome.operation !== 'scan') throw new Error('expected a scan outcome')
		if ('code' in outcome) throw new Error(`unexpected refusal: ${outcome.message}`)
		const image = outcome.image
		if (image?.format !== 'jpeg' || !('pixels' in image)) {
			throw new Error('expected a decoded JPEG scan')
		}
		expect(image).toMatchObject({ width: 8, height: 8 })
		expect(image.jpeg.slice(0, 2)).toEqual(Uint8Array.of(0xff, 0xd8))
		expect(image.jpeg.buffer.byteLength).toBe(image.jpeg.byteLength)
		expect(image.pixels.buffer.byteLength).toBe(image.pixels.byteLength)
		expect(collectPDFJobBuffers(outcome)).toEqual([image.pixels.buffer, image.jpeg.buffer])
		expect(isPDFJobResult(outcome)).toBe(true)

		const skippedOutcome = await executePDFJob(
			{
				operation: 'scan',
				source: { via: 'bytes', bytes: scanned },
				index: 0,
				scan: { decoded: false },
			},
			scanned,
		)
		if (skippedOutcome.operation !== 'scan') throw new Error('expected a scan outcome')
		if ('code' in skippedOutcome) {
			throw new Error(`unexpected refusal: ${skippedOutcome.message}`)
		}
		const skippedImage = skippedOutcome.image
		if (skippedImage?.format !== 'jpeg') throw new Error('expected a JPEG scan')
		expect('pixels' in skippedImage).toBe(false)
		expect(skippedImage).toMatchObject({ width: 8, height: 8 })
		expect(skippedImage.jpeg).toStrictEqual(image.jpeg)
		expect(skippedImage.jpeg.buffer.byteLength).toBe(skippedImage.jpeg.byteLength)
		expect(collectPDFJobBuffers(skippedOutcome)).toEqual([skippedImage.jpeg.buffer])
		expect(isPDFJobResult(skippedOutcome)).toBe(true)

		const vector = await executePDFJob({ ...job, index: 1 }, scanned)
		expect(vector).toEqual({ operation: 'scan', index: 1, image: undefined })
		expect(collectPDFJobBuffers(vector)).toEqual([])

		const decodedPdf = buildScannedPDF(
			'ASCIIHexDecode',
			new TextEncoder().encode(`${'ff'.repeat(64)}>`),
		)
		const decodedOutcome = await executePDFJob(
			{ operation: 'scan', source: { via: 'bytes', bytes: decodedPdf }, index: 0 },
			decodedPdf,
		)
		if (decodedOutcome.operation !== 'scan') throw new Error('expected a decoded scan outcome')
		if ('code' in decodedOutcome) throw new Error(`unexpected refusal: ${decodedOutcome.message}`)
		if (decodedOutcome.image?.format !== 'raw') throw new Error('expected a raw scan')
		expect(decodedOutcome.image).toMatchObject({ width: 8, height: 8 })
		expect(decodedOutcome.image.pixels.buffer.byteLength).toBe(
			decodedOutcome.image.pixels.byteLength,
		)
		expect(collectPDFJobBuffers(decodedOutcome)).toEqual([decodedOutcome.image.pixels.buffer])
	})

	it('extracts the text of a page in reading order under a layout', async () => {
		const outcome = await executePDFJob(
			{ operation: 'text', source, index: 0, layout: { gutter: 2 } },
			bytes,
		)
		if (outcome.operation !== 'text') throw new Error('expected a text outcome')
		if ('code' in outcome) throw new Error(`unexpected refusal: ${outcome.message}`)
		expect(outcome.index).toBe(0)
		expect(renderPDFText(outcome.text)).toBe('HELLO-PDF')
		expect(outcome.text).toMatchObject({ index: 0, width: 612, height: 792, unmapped: 0 })
		expect(isPDFJobResult(outcome)).toBe(true)
	})

	it('profiles what a page draws', async () => {
		const outcome = await executePDFJob({ operation: 'profile', source, index: 0 }, bytes)
		expect(outcome).toEqual({
			operation: 'profile',
			index: 0,
			profile: { glyphs: 9, unmapped: 0, hidden: 0, images: 0, paths: 0, coverage: 0 },
		})
	})

	it('reads only the source argument, never the job source', async () => {
		const job: PDFJob<unknown> = { operation: 'count', source: 'ignored' }
		await expect(executePDFJob(job, bytes)).resolves.toEqual({
			operation: 'count',
			count: 1,
			version: '1.4',
		})
	})

	it('runs concurrent jobs over one shared byte array without changing it', async () => {
		const copy = bytes.slice()
		const outcomes = await Promise.all([
			executePDFJob(
				{ operation: 'render', source, index: 0, render: { width: 16, height: 16 } },
				bytes,
			),
			executePDFJob({ operation: 'text', source, index: 0 }, bytes),
			executePDFJob({ operation: 'count', source }, bytes),
		])
		expect(outcomes.map((outcome) => outcome.operation)).toEqual(['render', 'text', 'count'])
		expect(outcomes.every((outcome) => isPDFJobResult(outcome))).toBe(true)
		expect(bytes).toEqual(copy)
	})

	describe('refusals', () => {
		it.for([
			['FORMAT', 'bytes with no header', { operation: 'count', source }, new Uint8Array([1, 2, 3])],
			['FORMAT', 'a page index past the end', { operation: 'text', source, index: 5 }, bytes],
			[
				'FORMAT',
				'a zero strip height',
				{ operation: 'render', source, index: 0, render: { rows: 0 } },
				bytes,
			],
			[
				'FORMAT',
				'a non-boolean scan decoded option',
				{ operation: 'scan', source, index: 0, scan: JSON.parse('{"decoded":"false"}') },
				buildScannedPDF(),
			],
			[
				'LIMIT',
				'a page past the extent cap',
				{ operation: 'profile', source, index: 0, limits: { extent: 100 } },
				bytes,
			],
			['CYCLE', 'a cyclic /Prev chain', { operation: 'count', source }, buildCyclicPrevPDF()],
			[
				'CYCLE',
				'a cyclic page tree',
				{ operation: 'scan', source, index: 0 },
				buildCyclicPagesPDF(),
			],
			[
				'ENCRYPTED',
				'an /Encrypt trailer',
				{ operation: 'png', source, index: 0 },
				buildEncryptedPDF(),
			],
			[
				'UNSUPPORTED',
				'a JBIG2 content stream',
				{ operation: 'text', source, index: 0 },
				buildUnsupportedFilterPDF(),
			],
			[
				'UNSUPPORTED',
				'a CCITT fax scan',
				{ operation: 'scan', source, index: 0 },
				buildScannedPDF('CCITTFaxDecode', Uint8Array.of(0, 1, 2, 3)),
			],
			[
				'UNSUPPORTED',
				'a JBIG2 scan',
				{ operation: 'scan', source, index: 0 },
				buildScannedPDF('JBIG2Decode', Uint8Array.of(0, 1, 2, 3)),
			],
			[
				'UNSUPPORTED',
				'a JPEG 2000 scan',
				{ operation: 'render', source, index: 0 },
				buildScannedPDF('JPXDecode', Uint8Array.of(0, 1, 2, 3)),
			],
			[
				'STATE',
				'a source read in the wrong state',
				{ operation: 'count', source },
				createFailingSource(new PDFError('The source is closed.', { code: 'STATE' })),
			],
		] as const)('resolves %s as a refusal value for %s', async ([code, , job, input]) => {
			const outcome = await executePDFJob(job, input)
			expect(outcome).toEqual({ operation: job.operation, code, message: expect.any(String) })
			expect(isPDFJobRefusal(outcome)).toBe(true)
			expect(isPDFJobResult(outcome)).toBe(false)
			expect(isPDFJobOutcome(outcome)).toBe(true)
		})

		it('rejects with ABORT when the signal has already aborted', async () => {
			await expect(
				executePDFJob({ operation: 'count', source }, bytes, AbortSignal.abort()),
			).rejects.toMatchObject({ code: 'ABORT' })
		})

		it('rejects with ABORT when the signal aborts after the job starts', async () => {
			const controller = new AbortController()
			const pending = executePDFJob(
				{ operation: 'render', source, index: 0, render: { width: 64, height: 64, rows: 1 } },
				bytes,
				controller.signal,
			)
			controller.abort(new Error('stop'))
			await expect(pending).rejects.toMatchObject({ code: 'ABORT' })
		})

		it('rejects with the SOURCE error a source raises', async () => {
			const failure = new PDFError('The disk is gone.', { code: 'SOURCE' })
			await expect(
				executePDFJob({ operation: 'count', source }, createFailingSource(failure)),
			).rejects.toBe(failure)
		})

		it('rejects with a non-PDF failure unchanged', async () => {
			const failure = new Error('unexpected')
			await expect(
				executePDFJob({ operation: 'count', source }, createFailingSource(failure)),
			).rejects.toBe(failure)
		})
	})
})

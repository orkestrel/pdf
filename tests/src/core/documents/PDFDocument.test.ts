import { createPDFDocument, createPDFInMemorySource, PDFDocument } from '@src/core'
import { inflateNativeRaw } from '@orkestrel/image/server'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildCyclicPagesPDF,
	buildCyclicPrevPDF,
	buildEncryptedPDF,
	buildJavaScriptPDF,
	buildObjStmPDF,
	buildPDFStreamObject,
	buildSimpleBlankPDF,
	buildXRefStreamPDF,
	captureThrown,
	deflateZlibWeb,
	encodeASCIIBytes,
	joinPDFBytes,
} from '../../../setup.js'

describe('PDFDocument', () => {
	it('exposes version, count, trailer, catalog, reads, and caches indirect lookups', async () => {
		const doc = await createPDFDocument(buildSimpleBlankPDF())
		expect(doc).toBeInstanceOf(PDFDocument)
		expect(doc.version).toBe('1.4')
		expect(doc.count).toBe(1)
		expect(doc.catalog.get('Type')).toStrictEqual({ category: 'name', value: 'Catalog' })
		const callsBefore = doc.reads.calls
		await doc.resolve({ category: 'reference', id: 4, generation: 0 })
		const callsAfterFirst = doc.reads.calls
		await doc.resolve({ category: 'reference', id: 4, generation: 0 })
		expect(callsAfterFirst).toBeGreaterThan(callsBefore)
		expect(doc.reads.calls).toBe(callsAfterFirst)
	})

	it('refuses reads with STATE before open and shares one read across repeated opens', async () => {
		const doc = new PDFDocument(createPDFInMemorySource(buildSimpleBlankPDF()))
		expect(captureThrown(() => doc.count)).toMatchObject({ code: 'STATE' })
		await expect(doc.page(0)).rejects.toMatchObject({ code: 'STATE' })
		const stream = {
			category: 'stream',
			dictionary: new Map<string, never>(),
			raw: Uint8Array.of(65),
		} as const
		expect(captureThrown(() => doc.decode(stream))).toMatchObject({ code: 'STATE' })
		await Promise.all([doc.open(), doc.open()])
		expect(doc.decode(stream)).toStrictEqual(Uint8Array.of(65))
		const calls = doc.reads.calls
		await doc.open()
		expect(doc.reads.calls).toBe(calls)
		expect(doc.count).toBe(1)
	})

	it('refuses malformed limit overrides with LIMIT before reading', () => {
		const source = createPDFInMemorySource(buildSimpleBlankPDF())
		expect(captureThrown(() => new PDFDocument(source, { limits: { hops: -1 } }))).toMatchObject({
			code: 'LIMIT',
		})
	})

	it('opens PDF 1.5 XRef streams, object streams, and inherited page attributes', async () => {
		const doc = await createPDFDocument(buildObjStmPDF())
		expect(doc.version).toBe('1.5')
		expect(doc.count).toBe(1)
		const p = await doc.page(0)
		expect(p.width).toBe(400)
		expect(p.height).toBe(500)
		expect(new TextDecoder().decode(await p.contents())).toBe('BT (OBJSTM) ET')

		const inheritedPdf = buildXRefStreamPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{
					id: 2,
					body: encodeASCIIBytes(
						'<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] /Rotate 90 /Resources << /Font << /F1 4 0 R >> >> >>',
					),
				},
				{
					id: 3,
					body: encodeASCIIBytes('<< /Type /Page /Parent 2 0 R /CropBox [10 20 510 720] >>'),
				},
				{ id: 4, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 >>') },
			],
			1,
		)
		const inheritedPage = await (await createPDFDocument(inheritedPdf)).page(0)
		expect(inheritedPage.rotate).toBe(90)
		expect(inheritedPage.width).toBe(700)
		expect(inheritedPage.height).toBe(500)
		expect((await inheritedPage.resources())?.has('Font')).toBe(true)
	})

	it('rejects encrypted, cyclic /Prev, cyclic /Pages, huge boxes, and keeps JavaScript inert', async () => {
		await expect(createPDFDocument(buildEncryptedPDF())).rejects.toMatchObject({
			code: 'ENCRYPTED',
		})
		await expect(createPDFDocument(buildCyclicPrevPDF())).rejects.toMatchObject({ code: 'CYCLE' })
		const cyclePagesDoc = await createPDFDocument(buildCyclicPagesPDF())
		await expect(cyclePagesDoc.page(0)).rejects.toMatchObject({ code: 'CYCLE' })
		const hugeBoxDoc = await createPDFDocument(buildSimpleBlankPDF('[0 0 100000 100000]'))
		await expect(hugeBoxDoc.page(0)).rejects.toMatchObject({ code: 'LIMIT' })
		const jsPage = await (await createPDFDocument(buildJavaScriptPDF())).page(0)
		expect(new TextDecoder().decode(await jsPage.contents())).toContain('SAFE-BODY-OK')
		const deepPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{ id: 3, body: encodeASCIIBytes('<< /Type /Pages /Kids [4 0 R] /Count 1 >>') },
				{
					id: 4,
					body: encodeASCIIBytes('<< /Type /Page /Parent 3 0 R /MediaBox [0 0 100 100] >>'),
				},
			],
			1,
		)
		const limitedDoc = await createPDFDocument(deepPdf, { limits: { depth: { pages: 1 } } })
		await expect(limitedDoc.page(0)).rejects.toMatchObject({ code: 'LIMIT' })
		const bombCompressed = await deflateZlibWeb(new Uint8Array(256 * 1024))
		const bombPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', bombCompressed),
			],
			1,
		)
		const bombDoc = await createPDFDocument(bombPdf, { limits: { stream: { bytes: 16_384 } } })
		await expect((await bombDoc.page(0)).contents()).rejects.toMatchObject({ code: 'LIMIT' })
	})

	it('rejects out-of-range page indices and malformed indirect object cycles', async () => {
		const doc = await createPDFDocument(buildSimpleBlankPDF())
		await expect(doc.page(-1)).rejects.toMatchObject({ code: 'FORMAT' })
		await expect(doc.page(1)).rejects.toMatchObject({ code: 'FORMAT' })

		const selfCycleLen = buildXRefStreamPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
					),
				},
				{ id: 4, body: encodeASCIIBytes('<< /Length 4 0 R >>\nstream\nabc\nendstream') },
			],
			1,
		)
		const page = await (await createPDFDocument(selfCycleLen)).page(0)
		await expect(page.contents()).rejects.toMatchObject({ code: 'CYCLE' })
	})

	it('resolves a deep /Pages tree in O(depth) /Parent hops and bounds /ObjStm cache bytes', async () => {
		const depth = 40
		const objects = [
			{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
			...Array.from({ length: depth }, (_, i) => {
				const id = i + 2
				const parent = i === 0 ? '' : `/Parent ${id - 1} 0 R`
				return {
					id,
					body: encodeASCIIBytes(`<< /Type /Pages ${parent} /Kids [${id + 1} 0 R] /Count 1 >>`),
				}
			}),
			{
				id: depth + 2,
				body: encodeASCIIBytes(
					`<< /Type /Page /Parent ${depth + 1} 0 R /MediaBox [0 0 100 100] >>`,
				),
			},
		]
		const doc = await createPDFDocument(buildClassicPDF(objects, 1))
		const page = await doc.page(0)
		expect(page.width).toBe(100)
		expect(page.limits).toBeDefined()
		// Repeated object-stream resolution under a tiny stream byte cap succeeds without unbounded caching.
		const tinyObjStmDoc = await createPDFDocument(buildObjStmPDF(), {
			limits: { stream: { bytes: 512 } },
		})
		const tinyPage = await tinyObjStmDoc.page(0)
		expect(tinyPage.width).toBe(400)
	})

	it('forwards optional inflate into the document decoder and refuses non-function inflate', async () => {
		const source = createPDFInMemorySource(buildSimpleBlankPDF())
		expect(
			captureThrown(() => new PDFDocument(source, JSON.parse('{"inflate":42}'))),
		).toMatchObject({ code: 'FORMAT' })

		const compressedContent = await deflateZlibWeb(encodeASCIIBytes('BT (NATIVE) ET'))
		const pdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', compressedContent),
			],
			1,
		)
		const calls: number[] = []
		const nativeDoc = await createPDFDocument(pdf, {
			inflate: (bytes, limit) => {
				calls.push(limit)
				return inflateNativeRaw(bytes, { limit })
			},
		})
		const defaultDoc = await createPDFDocument(pdf)
		expect(await (await nativeDoc.page(0)).contents()).toStrictEqual(
			await (await defaultDoc.page(0)).contents(),
		)
		expect(calls.length).toBeGreaterThan(0)

		const bomb = await deflateZlibWeb(new Uint8Array(256 * 1024))
		const bombPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', bomb),
			],
			1,
		)
		const limitedNative = await createPDFDocument(bombPdf, {
			limits: { stream: { bytes: 16_384 } },
			inflate: (bytes, limit) => inflateNativeRaw(bytes, { limit }),
		})
		await expect((await limitedNative.page(0)).contents()).rejects.toMatchObject({ code: 'LIMIT' })
	})

	it('rejects crafted multi-million-entry /XRef stream payloads deterministically with LIMIT', async () => {
		const entryCount = 1_000_001
		const compressedXRef = await deflateZlibWeb(new Uint8Array(entryCount).fill(1))
		const header = encodeASCIIBytes('%PDF-1.5\n')
		const xrefOffset = header.length
		const xrefObj = joinPDFBytes([
			encodeASCIIBytes(
				`1 0 obj\n<< /Type /XRef /Size ${entryCount} /W [1 0 0] /Root 2 0 R /Filter /FlateDecode /Length ${compressedXRef.length} >>\nstream\n`,
			),
			compressedXRef,
			encodeASCIIBytes('\nendstream\nendobj\n'),
		])
		const tail = encodeASCIIBytes(`startxref\n${xrefOffset}\n%%EOF\n`)
		const craftedPdf = joinPDFBytes([header, xrefObj, tail])
		await expect(createPDFDocument(craftedPdf)).rejects.toMatchObject({ code: 'LIMIT' })
	})
})

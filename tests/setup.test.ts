import { createRecorder } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildCyclicPagesPDF,
	buildCyclicPrevPDF,
	buildEncryptedPDF,
	buildJavaScriptPDF,
	buildMinimalCFFFont,
	buildMinimalGrayJPEG,
	buildMinimalTrueTypeSFNT,
	buildObjStmPDF,
	buildScannedPDF,
	buildSimpleBlankPDF,
	buildSyntheticJPEGFrame,
	buildUnsupportedFilterPDF,
	buildXRefStreamPDF,
	createFailingSource,
	createRangeFetchStub,
	decodeRGB24PNGForTest,
	deflateZlibWeb,
	encodeASCIIBytes,
	readPDFTextSample,
} from './setup.js'
import { encodePNGStream } from '@orkestrel/image'
import { createInMemoryWorkerPortPair } from './setupBrowser.js'

describe('shared PDF test setup builders', () => {
	it('builds a valid classic blank PDF that opens cleanly', async () => {
		const pdf = buildSimpleBlankPDF()
		expect(await readPDFTextSample(pdf)).toContain('HELLO-PDF')
	})

	it('builds malformed cyclic, encrypted, and javascript PDF fixtures', () => {
		expect(new TextDecoder().decode(buildCyclicPrevPDF())).toContain('/Prev')
		expect(new TextDecoder().decode(buildCyclicPagesPDF())).toContain('/Kids [2 0 R]')
		expect(new TextDecoder().decode(buildEncryptedPDF())).toContain('/Encrypt')
		expect(new TextDecoder().decode(buildJavaScriptPDF())).toContain('/OpenAction')
	})

	it('builds PDF 1.5 XRef stream and ObjStm fixtures', async () => {
		const xrefPdf = buildXRefStreamPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>'),
				},
			],
			1,
		)
		expect(new TextDecoder().decode(xrefPdf)).toContain('/Type /XRef')
		expect(new TextDecoder().decode(buildObjStmPDF())).toContain('/Type /ObjStm')
		const deflated = await deflateZlibWeb(encodeASCIIBytes('hello'))
		expect(deflated.length).toBeGreaterThan(2)
		const raw = buildClassicPDF([{ id: 1, body: encodeASCIIBytes('<< >>') }], 1)
		const stub = createRangeFetchStub({ bytes: raw })
		const resp = await stub('https://example.com/a.pdf', { headers: { range: 'bytes=0-3' } })
		expect(resp.status).toBe(206)
	})

	it('builds a scanned, an unsupported-filter, and a failing-source fixture', async () => {
		const scanned = new TextDecoder().decode(buildScannedPDF())
		expect(scanned).toContain('/Filter /DCTDecode')
		expect(scanned).toContain('/Count 2')
		expect(new TextDecoder().decode(buildScannedPDF('CCITTFaxDecode', Uint8Array.of(0)))).toContain(
			'/Filter /CCITTFaxDecode',
		)
		expect(new TextDecoder().decode(buildUnsupportedFilterPDF())).toContain('/Filter /JBIG2Decode')
		const reason = new Error('refused read')
		const source = createFailingSource(reason, 64)
		expect(source.size).toBe(64)
		await expect(source.read(0, 1)).rejects.toBe(reason)
	})

	it('builds minimal TrueType, CFF, JPEG, and decodes RGB24 PNG test fixtures', async () => {
		expect(buildMinimalTrueTypeSFNT().length).toBeGreaterThan(100)
		expect(buildMinimalCFFFont().length).toBeGreaterThan(20)
		expect(buildMinimalGrayJPEG().slice(0, 2)).toStrictEqual(Uint8Array.of(0xff, 0xd8))
		expect(buildSyntheticJPEGFrame(8, 8, 3).slice(0, 2)).toStrictEqual(Uint8Array.of(0xff, 0xd8))
		const pixels = Uint8Array.of(10, 20, 30, 40, 50, 60)
		const png = await encodePNGStream(2, 1, [{ width: 2, height: 1, samples: pixels }])
		expect(decodeRGB24PNGForTest(png)).toStrictEqual({ width: 2, height: 1, pixels })
	})

	it('creates an in-memory worker port pair that delivers messages by reference and detaches listeners', async () => {
		const { client, server } = createInMemoryWorkerPortPair()
		const received = Promise.withResolvers<unknown>()
		const marker = { ok: true }
		server.addEventListener('message', (event: MessageEvent) => {
			received.resolve(event.data)
		})
		client.postMessage(marker)
		expect(await received.promise).toBe(marker)
		const onClient = createRecorder<readonly [event: MessageEvent]>()
		client.addEventListener('message', onClient.handler)
		client.removeEventListener('message', onClient.handler)
		server.postMessage('ignored')
		await Promise.resolve()
		await Promise.resolve()
		expect(onClient.count).toBe(0)
	})
})

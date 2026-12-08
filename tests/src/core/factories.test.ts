import {
	createPDFDocument,
	createPDFHTTPSource,
	createPDFJobSource,
	createPDFPageAnalyzer,
	createPDFPageRenderer,
	isPDFError,
	PDFHTTPSource,
	PDFInMemorySource,
	PDFMeteredSource,
	PDFPageAnalyzer,
	renderPDFText,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildSimpleBlankPDF, captureThrown, createRangeFetchStub } from '../../setup.js'
import { startRangeFixtureServer } from '../../setupServer.js'

describe('createPDFHTTPSource', () => {
	const bytes = buildSimpleBlankPDF()

	it('probes one byte and sizes the source from the 206 Content-Range total', async () => {
		const source = await createPDFHTTPSource('https://example.com/a.pdf', {
			fetch: createRangeFetchStub({ bytes }),
		})
		expect(source).toBeInstanceOf(PDFHTTPSource)
		expect(source.size).toBe(bytes.length)
	})

	it('refuses a server that answers the probe with 200 as SOURCE', async () => {
		const refused = await createPDFHTTPSource('https://example.com/a.pdf', {
			fetch: createRangeFetchStub({ bytes, mode: 'ignore-range' }),
		}).catch((error: unknown) => error)
		expect(isPDFError(refused) ? refused.code : undefined).toBe('SOURCE')
		expect(isPDFError(refused) ? refused.message : '').toMatch(/ignores range requests/)
	})

	it('rejects the probe with ABORT when the signal has already aborted', async () => {
		await expect(
			createPDFHTTPSource('https://example.com/a.pdf', {
				fetch: createRangeFetchStub({ bytes }),
				signal: AbortSignal.abort(),
			}),
		).rejects.toMatchObject({ code: 'ABORT' })
	})
})

describe('createPDFPageRenderer', () => {
	it.for([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
		'refuses %s strip rows with FORMAT',
		async (rows) => {
			const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
			const thrown = captureThrown(() => createPDFPageRenderer(page, { rows }))
			expect(isPDFError(thrown) ? thrown.code : undefined).toBe('FORMAT')
		},
	)

	it('accepts one strip row and defaults to 64', async () => {
		const page = await (await createPDFDocument(buildSimpleBlankPDF())).page(0)
		expect(createPDFPageRenderer(page, { rows: 1 }).rows).toBe(1)
		expect(createPDFPageRenderer(page).rows).toBe(64)
	})
})

describe('createPDFPageAnalyzer', () => {
	it('creates a page analyzer instance that reads nothing until asked', async () => {
		const metered = new PDFMeteredSource(new PDFInMemorySource(buildSimpleBlankPDF()))
		const page = await (await createPDFDocument(metered)).page(0)
		const before = metered.profile.calls
		const analyzer = createPDFPageAnalyzer(page, { layout: { gutter: 2 } })
		expect(analyzer).toBeInstanceOf(PDFPageAnalyzer)
		expect(metered.profile.calls).toBe(before)
		expect(renderPDFText(await analyzer.text())).toBe('HELLO-PDF')
		expect(metered.profile.calls).toBeGreaterThan(before)
	})
})

describe('createPDFJobSource', () => {
	const bytes = buildSimpleBlankPDF()

	it('opens a bytes source in memory over the same bytes', async () => {
		const source = await createPDFJobSource({ via: 'bytes', bytes })
		expect(source).toBeInstanceOf(PDFInMemorySource)
		expect(source.size).toBe(bytes.length)
		expect(new TextDecoder().decode(await source.read(0, 5))).toBe('%PDF-')
	})

	it('probes a url source over real HTTP range requests with its piece cap', async () => {
		const server = await startRangeFixtureServer(bytes)
		try {
			const source = await createPDFJobSource({ via: 'url', url: server.url, piece: 64 })
			expect(source.size).toBe(bytes.length)
			expect((await createPDFDocument(source)).count).toBe(1)
			expect(server.requests[0]).toBe('bytes=0-0')
			const spans = server.requests
				.slice(1)
				.map((range) => /^bytes=(\d+)-(\d+)$/u.exec(range))
				.map((match) => Number(match?.[2] ?? Number.NaN) - Number(match?.[1] ?? 0) + 1)
			expect(spans.length).toBeGreaterThan(1)
			expect(spans.every((span) => span >= 1 && span <= 64)).toBe(true)
		} finally {
			await server.close()
		}
	})

	it('rejects a url source with ABORT when the signal has already aborted', async () => {
		const server = await startRangeFixtureServer(bytes)
		try {
			await expect(
				createPDFJobSource({ via: 'url', url: server.url }, { signal: AbortSignal.abort() }),
			).rejects.toMatchObject({ code: 'ABORT' })
			expect(server.requests).toEqual([])
		} finally {
			await server.close()
		}
	})
})

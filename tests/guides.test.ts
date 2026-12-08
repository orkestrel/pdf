// The consumer-side guides-parity drop-in: runs `@orkestrel/guide`'s checks against
// this repo's own `guides/README.md` manifest. The constants that follow are this
// package's own, as is the executed section that closes the file.

import { GuideCommand } from '@orkestrel/guide/server'
import { readInventory } from '@orkestrel/test/server'
import { createVitest } from 'vitest/node'

/** Every fence language this package's guides are allowed to use. */
const FENCE_LANGUAGES = Object.freeze(['ts'])
/** The fence language whose blocks count as worked examples. */
const EXAMPLE_LANGUAGE = 'ts'
/** The package identity that binds its manifest, module map, and README pitch. */
const PACKAGE_NAME = '@orkestrel/pdf'
/** The one guide this package sources, whose tagline the README pitch equals. */
const GUIDE_SPEC = 'guides/pdf.md'
/** Each import specifier this package's own guides may resolve against. */
const MODULES = Object.freeze({
	[PACKAGE_NAME]: 'src/core',
	'@src/core': 'src/core',
	'@src/browser': 'src/browser',
	'@src/server': 'src/server',
	[`${PACKAGE_NAME}/browser`]: 'src/browser',
	[`${PACKAGE_NAME}/server`]: 'src/server',
})
/**
 * Declarations deliberately kept out of the barrel, as `computeSymbolKey` strings.
 *
 * Every declaration this package writes reaches its environment barrel, so the list is empty. A
 * name placed here is stranded on purpose, and the assertion that follows fails when a listed
 * name stops being stranded, so the list cannot rot.
 */
const INTERNAL: readonly string[] = Object.freeze([])

await new GuideCommand({
	root: new URL('../', import.meta.url),
	patterns: ['src/**/*.ts', 'tests/**/*.ts', 'guides/*.md', '*.md', 'package.json'],
	modules: MODULES,
	languages: FENCE_LANGUAGES,
	language: EXAMPLE_LANGUAGE,
	reader: readInventory,
	runner: createVitest,
}).execute(async ({ files, report, rows }) => {
	const { isRecord, parseJSON } = await import('@orkestrel/contract')
	const {
		computeSymbolKey,
		createSourceManager,
		extractFenceImports,
		findMissing,
		findMissingSymbols,
		findUnexampled,
		isExternalLink,
		resolveLink,
	} = await import('@orkestrel/guide')
	const { requireValue } = await import('@orkestrel/test')
	const { createScratch } = await import('@orkestrel/test/server')
	const {
		advancePDFScan,
		collectPDFJobBuffers,
		collectPDFTextBlocks,
		computePDFGrid,
		computePDFPageTransform,
		createPDFDocument,
		createPDFHTTPSource,
		createPDFJobSource,
		createPDFPageAnalyzer,
		createPDFPageRenderer,
		encodePDFPNG,
		executePDFJob,
		inferPDFPageCategory,
		PDF_DEFAULT_PAGE_THRESHOLD,
		renderPDFText,
		isPDFDictionary,
		isPDFError,
		isPDFJobOutcome,
		isPDFJobRefusal,
		isPDFName,
		isPDFStream,
		readPDFContentTokens,
		PDF_DEFAULT_LIMIT_POLICY,
		PDF_SCAN_INITIAL,
		PDF_SCAN_BLOCKING_OPERATORS,
		PDFDocument,
		PDFError,
		PDFFontProgram,
		PDFStreamDecoder,
		PDFJPEGDecoder,
		PDFInMemorySource,
		PDFMeteredSource,
		transformPDFPoint,
	} = await import('@src/core')
	const { createPDFBlobSource, executePDFWebJob, PDFBlobSource, servePDFWebWorker } =
		await import('@src/browser')
	const { createPDFFileSource, createPDFNodeWorker, executePDFNodeJob, servePDFNodeWorker } =
		await import('@src/server')
	const {
		buildClassicPDF,
		buildEncryptedPDF,
		buildMinimalGrayJPEG,
		buildMinimalTrueTypeSFNT,
		buildFilteredStream,
		buildPDFStreamObject,
		buildSimpleBlankPDF,
		deflateZlibWeb,
		encodeASCIIBytes,
	} = await import('./setup.js')
	const { startRangeFixtureServer } = await import('./setupServer.js')
	const { writeFileSync } = await import('node:fs')
	const { join } = await import('node:path')
	const { describe, expect, it } = await import('vitest')
	const sources = createSourceManager({ files, modules: MODULES })
	const own = requireValue(
		rows.find((row) => row.entry.spec === GUIDE_SPEC),
		`Missing manifest row: ${GUIDE_SPEC}`,
	)
	const manifest = parseJSON(requireValue(files['package.json'], 'Missing inventory: package.json'))
	if (!isRecord(manifest)) throw new Error('Invalid package manifest: package.json')

	it('lists at least one guide in the manifest', () => {
		expect(report.input).toEqual([])
		expect(rows.length).toBeGreaterThan(0)
		expect(own.entry.spec).toBe(GUIDE_SPEC)
	})

	// The README's pitch and the guide's tagline are one text, each read as the blockquote
	// under its file's H1. `README.md` is outside the concept index, so the reader is
	// applied to it directly rather than through a manifest row.
	it('opens the README with the guide tagline', () => {
		expect(manifest.name).toBe(PACKAGE_NAME)
		expect(report.pitch).toEqual([])
	})

	it('describes the package with the guide tagline', () => {
		expect(manifest.description).toBe(
			'A bounded-memory PDF reader, rasterizer, and text extractor: random-access byte sources, a lazy random-access parser, strip-by-strip RGB24 rendering with a PNG encoder, reading-order text, and pooled worker jobs, in pure TypeScript for Node and the browser.',
		)
	})

	describe.for(rows.map((row) => [row.entry.concept, row] as const))(
		'%s',
		([, { entry, guide, source }]) => {
			it('uses only listed fence languages', () => {
				expect(report.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('extracts a non-empty documented surface', () => {
				expect(guide.surface().length).toBeGreaterThan(0)
			})
			it('re-exports every direct declaration that is not named internal', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(stranded.filter((key) => !INTERNAL.includes(key))).toEqual([])
			})
			it('names no symbol internal that the barrel already exports', () => {
				const stranded = findMissingSymbols(source.exports(), source.surface())
				expect(INTERNAL.filter((key) => !stranded.includes(key))).toEqual([])
			})
			it('re-exports only direct declarations', () => {
				expect(findMissingSymbols(source.surface(), source.exports())).toEqual([])
			})
			it('documents every barrel export', () => {
				expect(findMissingSymbols(source.surface(), guide.surface())).toEqual([])
			})
			it('documents only barrel exports', () => {
				expect(findMissingSymbols(guide.surface(), source.surface())).toEqual([])
			})

			it('exposes no hidden module-scope declarations', () => {
				expect(source.hidden().map(computeSymbolKey)).toEqual([])
			})

			const methodGroups = guide.methods().map((group) => {
				const members = source.methods(group.interface).map((method) => method.name)
				const documented = group.methods.map((method) => method.name)
				const entity = group.interface.replace(/Interface$/, '')
				const examples =
					entity === group.interface
						? source.examples(group.interface).map((example) => example.name)
						: source
								.examples(group.interface)
								.map((example) => example.name)
								.concat(source.examples(entity).map((example) => example.name))
				return [group.interface, { group, members, documented, entity, examples }] as const
			})

			describe.for(methodGroups)('%s', ([, { group, members, documented, entity }]) => {
				it('documents at least one method', () => {
					expect(group.methods.length).toBeGreaterThan(0)
				})
				it('documents every interface method', () => {
					expect(findMissing(members, documented)).toEqual([])
				})
				it('documents no phantom method', () => {
					expect(findMissing(documented, members)).toEqual([])
				})
				it('exposes no undocumented method on the entity class', () => {
					const extra =
						entity === group.interface
							? []
							: findMissing(
									source.methods(entity).map((method) => method.name),
									documented,
								)
					expect(extra).toEqual([])
				})
			})

			// The equality gate: a `Summary` cell against its export's description paragraph, a
			// `Signature` cell against the compiler's projection. `findDrift` owns the comparison
			// and names the guide and source; converge them with `npm run test:guides -- --to guide`,
			// never by weakening this assertion.
			it('keeps every compared summary and example equal to its source', () => {
				expect(report.drift.filter((finding) => finding.spec === entry.spec)).toEqual([])
			})

			it('documents an example for every Surface function', () => {
				expect(report.examples.functions.filter((finding) => finding.spec === entry.spec)).toEqual(
					[],
				)
			})

			describe.for(methodGroups)('%s examples', ([, { documented, examples }]) => {
				it('documents an example for every method', () => {
					const fences = guide
						.fences()
						.filter((fence) => fence.language === EXAMPLE_LANGUAGE)
						.map((fence) => fence.code)
					expect(findUnexampled(documented, fences, examples)).toEqual([])
				})
			})

			it('imports only real exports in every ```ts fence', () => {
				const fences = guide.fences().filter((fence) => fence.language === EXAMPLE_LANGUAGE)
				const missing = fences
					.flatMap((fence) => extractFenceImports(fence.code))
					.flatMap(({ specifier, names }) => {
						const imported = sources.source(specifier)
						return imported === undefined
							? []
							: findMissing(
									names,
									imported.surface().map((symbol) => symbol.name),
								)
					})
				expect(missing).toEqual([])
			})

			it('resolves every relative link', () => {
				const broken = guide
					.links()
					.filter((href) => !isExternalLink(href))
					.map((href) => resolveLink(entry.spec, href))
					.filter((path) => !source.exists(path))
				expect(broken).toEqual([])
			})
			it('links only to test files that exist', () => {
				const missing = guide
					.tests()
					.map((href) => resolveLink(entry.spec, href))
					.filter((path) => !source.exists(path))
				expect(missing).toEqual([])
			})
		},
	)

	// Every preceding assertion proves a name resolves; none proves a value. The fences in
	// `guides/pdf.md` each state a value in a trailing comment, so they are transcribed here and
	// run against the real exports — a fence whose comment stops matching what the code returns
	// reddens one of these. Change a fence, change its transcription.
	describe('pdf.md fences return the values they claim', () => {
		const bytes = buildSimpleBlankPDF()

		it('streams a 64 by 64 raster in 16-row strips in the Surface fence', async () => {
			const document = await createPDFDocument(bytes)
			const page = await document.page(0)
			const renderer = createPDFPageRenderer(page, { width: 64, height: 64, rows: 16 })
			const lengths: number[] = []
			for await (const strip of renderer.strips()) lengths.push(strip.pixels.length)
			expect(lengths).toEqual([3072, 3072, 3072, 3072])
		})

		it('meters the reads of an opened document in the metering fence', async () => {
			const metered = new PDFMeteredSource(new PDFInMemorySource(bytes))
			const header = await metered.read(0, 8)
			expect(new TextDecoder().decode(header)).toBe('%PDF-1.4')

			const document = await createPDFDocument(metered)
			const page = await document.page(0)
			expect(document.count).toBe(1)
			expect(page.width).toBe(612)
			expect(page.height).toBe(792)
			expect(metered.profile.calls > 1).toBe(true)
		})

		it('resolves objects and decodes streams in the resolve fence', async () => {
			const document = new PDFDocument(new PDFInMemorySource(bytes))
			await document.open()
			const page = await document.page(0)

			const dictionary = await document.resolve(page.reference)
			expect(isPDFDictionary(dictionary) && isPDFName(dictionary.get('Type'))).toBe(true)

			const resources = await page.resources()
			expect(resources?.has('Font')).toBe(true)
			const contents = await page.contents()
			expect(new TextDecoder().decode(contents)).toBe(
				'BT\n/F1 18 Tf\n72 700 Td\n(HELLO-PDF) Tj\nET\n',
			)

			const stream = await document.resolve({ category: 'reference', id: 5, generation: 0 })
			expect(isPDFStream(stream) && document.decode(stream).length === contents.length).toBe(true)
		})

		it('streams strips, assembles a raster, and encodes a PNG in the strips fence', async () => {
			const document = await createPDFDocument(bytes)
			const page = await document.page(0)
			const renderer = createPDFPageRenderer(page, { width: 64, height: 64, rows: 16 })

			const heights: number[] = []
			for await (const strip of renderer.strips()) heights.push(strip.height)
			expect(heights).toEqual([16, 16, 16, 16])

			const raster = await renderer.render()
			expect(raster.peak).toBe(3072)
			const png = await raster.png()
			expect(png.slice(0, 4)).toEqual(Uint8Array.of(137, 80, 78, 71))
			const encoded = await encodePDFPNG(raster.width, raster.height, raster.pixels)
			expect(encoded.length === png.length).toBe(true)
		})

		it('scans a JPEG page and answers undefined for a vector page in the scan fence', async () => {
			const jpeg = buildMinimalGrayJPEG()
			const scanBytes = buildClassicPDF(
				[
					{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
					{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>') },
					{
						id: 3,
						body: encodeASCIIBytes(
							'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
						),
					},
					buildPDFStreamObject(
						4,
						'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
						jpeg,
					),
					buildPDFStreamObject(5, '', encodeASCIIBytes('q 8 0 0 8 0 0 cm /Im1 Do Q')),
					{
						id: 6,
						body: encodeASCIIBytes(
							'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Contents 7 0 R >>',
						),
					},
					buildPDFStreamObject(7, '', encodeASCIIBytes('0 0 8 8 re f')),
				],
				1,
			)
			const document = await createPDFDocument(scanBytes)
			const scanned = await createPDFPageRenderer(await document.page(0)).scan()
			expect(scanned?.format).toBe('jpeg')
			expect(scanned?.format === 'jpeg' && scanned.jpeg.length > 0).toBe(true)
			expect(await createPDFPageRenderer(await document.page(1)).scan()).toBeUndefined()
		})

		it('sizes a raster on the vision token grid in the grid fence', async () => {
			const page = await (await createPDFDocument(bytes)).page(0)
			const grid = computePDFGrid(612, 792, { preset: 'dense' })
			expect(grid.width).toBe(896)
			expect(grid.height).toBe(1152)
			expect(grid.tokens).toBe(1008)

			expect(createPDFPageRenderer(page, { preset: 'dense' }).width).toBe(896)
			expect(computePDFGrid(612, 792, { preset: 'sparse' }).tokens).toBe(300)
			expect(computePDFGrid(612, 792, { preset: 'balanced' }).tokens).toBeLessThanOrEqual(512)
		})

		it('scans content tokens and maps page space to pixels in the scan fence', () => {
			const tokens = readPDFContentTokens(new TextEncoder().encode('q 8 0 0 8 0 0 cm /Im1 Do Q'))
			expect(tokens.length).toBe(11)
			expect(
				tokens.some(
					(token) =>
						token.category === 'operator' && PDF_SCAN_BLOCKING_OPERATORS.includes(token.value),
				),
			).toBe(false)

			const scan = tokens.reduce(advancePDFScan, PDF_SCAN_INITIAL)
			expect(scan.count).toBe(1)
			expect(scan.name).toBe('Im1')
			expect(scan.drawn).toEqual([8, 0, 0, 8, 0, 0])

			const matrix = computePDFPageTransform([0, 0, 100, 200], 0, 50, 100)
			expect(transformPDFPoint(matrix, 0, 200)).toEqual([0, 0])
		})

		it('extracts text and profiles a page in the analyzer fence', async () => {
			const document = await createPDFDocument(bytes)
			const analyzer = createPDFPageAnalyzer(await document.page(0))
			const text = await analyzer.text()
			expect(renderPDFText(text)).toBe('HELLO-PDF')
			expect(text.unmapped).toBe(0)

			const profile = await analyzer.profile()
			expect(profile.glyphs).toBe(9)
			expect(inferPDFPageCategory(profile)).toBe('blank')
			expect(inferPDFPageCategory(profile, { ...PDF_DEFAULT_PAGE_THRESHOLD, glyphs: 8 })).toBe(
				'digital',
			)
		})

		it('orders a heading above two columns and reads an OCR scan in the reading-order fence', () => {
			const blocks = collectPDFTextBlocks([
				{ box: [300, 40, 340, 50], text: 'Right', size: 10, hidden: false },
				{ box: [0, 40, 30, 50], text: 'Left', size: 10, hidden: false },
				{ box: [0, 0, 340, 14], text: 'Heading', size: 14, hidden: false },
			])
			expect(blocks.map((block) => block.lines[0])).toEqual(['Heading', 'Left', 'Right'])
			expect(
				inferPDFPageCategory({
					glyphs: 120,
					unmapped: 0,
					hidden: 120,
					images: 1,
					paths: 0,
					coverage: 1,
				}),
			).toBe('scanned')
		})

		it('reads over HTTP range requests in the HTTP fence', async () => {
			const server = await startRangeFixtureServer(bytes)
			try {
				const source = await createPDFHTTPSource(server.url)
				const document = await createPDFDocument(source)
				expect(document.count).toBe(1)
			} finally {
				await server.close()
			}
		})

		it('reads a Blob through the browser face in the Blob fence', async () => {
			const blob = new PDFBlobSource(new Blob([bytes]))
			expect(new TextDecoder().decode(await blob.read(0, 5))).toBe('%PDF-')
			const document = await createPDFDocument(createPDFBlobSource(new Blob([bytes])))
			expect(document.count).toBe(1)
		})

		it('reads a local file and releases its descriptor in the file fence', async () => {
			const scratch = createScratch({ prefix: 'pdf-guide-file-' })
			try {
				const path = join(scratch.path, 'document.pdf')
				writeFileSync(path, bytes)
				const source = await createPDFFileSource(path)
				const document = await createPDFDocument(source)
				expect(document.count).toBe(1)
				expect(new TextDecoder().decode(await source.read(0, 5))).toBe('%PDF-')
				await source.destroy()
				expect(source.destroyed).toBe(true)
			} finally {
				scratch.destroy()
			}
		})

		it('decodes a Flate stream, a JPEG, and a glyph outline in the decoders fence', async () => {
			const flateStream = buildFilteredStream(
				'FlateDecode',
				await deflateZlibWeb(encodeASCIIBytes('hello pdf')),
			)
			const decoder = new PDFStreamDecoder({ limits: PDF_DEFAULT_LIMIT_POLICY.stream })
			expect(new TextDecoder().decode(decoder.decode(flateStream))).toBe('hello pdf')

			const decoded = new PDFJPEGDecoder(buildMinimalGrayJPEG()).decode()
			expect(decoded.rgb.length === decoded.width * decoded.height * 3).toBe(true)

			const font = {
				composite: false,
				widths: { missing: 500, codes: new Map<number, number>() },
				encoding: {
					names: new Map([[65, 'A']]),
					unicodes: new Map([[65, 65]]),
				},
			}
			const program = new PDFFontProgram(buildMinimalTrueTypeSFNT())
			const outline = program.outline(font, 65)
			expect(outline[0]?.command).toBe('M')
		})

		it('branches on a refusal code in the refusal fence', async () => {
			const page = await (await createPDFDocument(bytes)).page(0)
			const garbage = await createPDFDocument(new Uint8Array([1, 2, 3])).catch(
				(error: unknown) => error,
			)
			expect(isPDFError(garbage) ? garbage.code : undefined).toBe('FORMAT')

			const aborted = await createPDFPageRenderer(page)
				.scan(AbortSignal.abort())
				.catch((error: unknown) => error)
			expect(isPDFError(aborted) ? aborted.code : undefined).toBe('ABORT')

			const refusal = new PDFError('Encrypted PDF.', { code: 'ENCRYPTED' })
			expect(isPDFError(refusal)).toBe(true)
			expect(isPDFError(new Error('Encrypted PDF.'))).toBe(false)
		})

		it('answers a count, a PNG, and an encrypted refusal in the job fence', async () => {
			const encryptedBytes = buildEncryptedPDF()
			const count = await executePDFJob(
				{ operation: 'count', source: { via: 'bytes', bytes } },
				bytes,
			)
			expect(count).toEqual({ operation: 'count', count: 1, version: '1.4' })

			const job = {
				operation: 'png',
				source: { via: 'bytes', bytes },
				index: 0,
				render: { width: 64, height: 64 },
			} as const
			const png = await executePDFJob(job, await createPDFJobSource(job.source))
			expect(isPDFJobOutcome(png)).toBe(true)
			expect(collectPDFJobBuffers(png).length).toBe(1)

			const refused = await executePDFJob(
				{ operation: 'text', source: { via: 'bytes', bytes: encryptedBytes }, index: 0 },
				encryptedBytes,
			)
			expect(isPDFJobRefusal(refused)).toBe(true)
			expect(refused).toEqual({
				operation: 'text',
				code: 'ENCRYPTED',
				message: 'Encrypted PDF documents are not supported.',
			})
		})

		it('creates and destroys a thread pool and runs a path job in the worker-thread fence', async () => {
			const worker = createPDFNodeWorker({
				script: new URL('./src/server/fixtures/pdfWorker.ts', import.meta.url),
				concurrency: 4,
			})
			await worker.destroy()

			const scratch = createScratch({ prefix: 'pdf-guide-job-' })
			try {
				const path = join(scratch.path, 'document.pdf')
				writeFileSync(path, bytes)
				await expect(
					executePDFNodeJob({ operation: 'count', source: { via: 'path', path } }),
				).resolves.toEqual({ operation: 'count', count: 1, version: '1.4' })
			} finally {
				scratch.destroy()
			}
			expect(servePDFNodeWorker()).toBeUndefined()
		})

		it('runs a blob job and leaves the main thread unserved in the Web Worker fence', async () => {
			await expect(
				executePDFWebJob({ operation: 'count', source: { via: 'blob', blob: new Blob([bytes]) } }),
			).resolves.toEqual({ operation: 'count', count: 1, version: '1.4' })
			expect(servePDFWebWorker()).toBeUndefined()
			expect(bytes.byteLength > 0).toBe(true)
		})
	})
})

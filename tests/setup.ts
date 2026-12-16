import type {
	PDFObject,
	PDFRasterStrip,
	PDFSourceInput,
	PDFSourceInterface,
	PDFStream,
} from '@src/core'
import { encodeUTF8 } from '@orkestrel/codec'
import { createPDFDocument, PDF_DEFAULT_LIMIT_POLICY, PDFStreamDecoder } from '@src/core'

export interface PDFFixtureObject {
	readonly id: number
	readonly body: Uint8Array<ArrayBuffer>
}

export interface RangeFetchStubOptions {
	readonly bytes: Uint8Array
	readonly mode?: 'range' | 'ignore-range' | 'bad-content-range' | 'short-body'
	readonly status?: number
}

export function encodeASCIIBytes(text: string): Uint8Array<ArrayBuffer> {
	return encodeUTF8(text) ?? new Uint8Array(0)
}

export function joinPDFBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	const total = parts.reduce((sum, part) => sum + part.length, 0)
	const out = new Uint8Array(total)
	let offset = 0
	for (let index = 0; index < parts.length; index += 1) {
		const part = parts[index]
		if (part === undefined) continue
		out.set(part, offset)
		offset += part.length
	}
	return out
}

export function buildPDFStreamObject(
	id: number,
	dictEntries: string,
	payload: Uint8Array,
): PDFFixtureObject {
	return {
		id,
		body: joinPDFBytes([
			encodeASCIIBytes(`<< ${dictEntries} /Length ${payload.length} >>\nstream\n`),
			payload,
			encodeASCIIBytes('\nendstream'),
		]),
	}
}

export function buildClassicPDF(
	objects: readonly PDFFixtureObject[],
	rootId: number,
	extraTrailer = '',
): Uint8Array<ArrayBuffer> {
	const header = encodeASCIIBytes('%PDF-1.4\n')
	const chunks: Uint8Array[] = [header]
	const offsets = new Map<number, number>()
	let pos = header.length
	for (let index = 0; index < objects.length; index += 1) {
		const obj = objects[index]
		if (obj === undefined) continue
		offsets.set(obj.id, pos)
		const open = encodeASCIIBytes(`${obj.id} 0 obj\n`)
		const close = encodeASCIIBytes('\nendobj\n')
		chunks.push(open, obj.body, close)
		pos += open.length + obj.body.length + close.length
	}
	const xrefOffset = pos
	const maxId = objects.reduce((max, obj) => Math.max(max, obj.id), rootId)
	const lines = [`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`]
	for (let id = 1; id <= maxId; id += 1) {
		const off = offsets.get(id)
		lines.push(
			off === undefined ? '0000000000 65535 f \n' : `${String(off).padStart(10, '0')} 00000 n \n`,
		)
	}
	lines.push(
		`trailer\n<< /Size ${maxId + 1} /Root ${rootId} 0 R ${extraTrailer}>>\nstartxref\n${xrefOffset}\n%%EOF\n`,
	)
	chunks.push(encodeASCIIBytes(lines.join('')))
	return joinPDFBytes(chunks)
}

export function buildSimpleBlankPDF(mediaBox = '[0 0 612 792]'): Uint8Array<ArrayBuffer> {
	const objects: readonly PDFFixtureObject[] = [
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
		{
			id: 3,
			body: encodeASCIIBytes(
				`<< /Type /Page /Parent 2 0 R /MediaBox ${mediaBox} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
			),
		},
		{ id: 4, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
		buildPDFStreamObject(5, '', encodeASCIIBytes('BT\n/F1 18 Tf\n72 700 Td\n(HELLO-PDF) Tj\nET\n')),
	]
	return buildClassicPDF(objects, 1)
}

export function buildCyclicPrevPDF(): Uint8Array<ArrayBuffer> {
	const base = buildSimpleBlankPDF()
	const text = new TextDecoder().decode(base)
	const xrefPos = text.indexOf('xref\n')
	const updated = text.replace('/Root 1 0 R ', `/Root 1 0 R /Prev ${xrefPos} `)
	return encodeASCIIBytes(updated)
}

export function buildCyclicPagesPDF(): Uint8Array<ArrayBuffer> {
	return buildClassicPDF(
		[
			{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
			{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [2 0 R] /Count 1 >>') },
		],
		1,
	)
}

export function buildEncryptedPDF(): Uint8Array<ArrayBuffer> {
	const objects: readonly PDFFixtureObject[] = [
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
		{ id: 3, body: encodeASCIIBytes('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>') },
		{ id: 4, body: encodeASCIIBytes('<< /Filter /Standard /V 4 /R 4 /O <00> /U <00> /P -4 >>') },
	]
	return buildClassicPDF(objects, 1, '/Encrypt 4 0 R ')
}

export function buildJavaScriptPDF(): Uint8Array<ArrayBuffer> {
	const objects: readonly PDFFixtureObject[] = [
		{
			id: 1,
			body: encodeASCIIBytes(
				'<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >> >>',
			),
		},
		{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
		{
			id: 3,
			body: encodeASCIIBytes(
				'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
			),
		},
		buildPDFStreamObject(4, '', encodeASCIIBytes('BT\n(SAFE-BODY-OK) Tj\nET\n')),
	]
	return buildClassicPDF(objects, 1)
}

/**
 * Builds a two-page 8 by 8 point PDF: page `0` draws one image stream under `filter` over the whole
 * page, and page `1` fills a vector rectangle. Default image: the minimal gray `DCTDecode` JPEG.
 */
export function buildScannedPDF(
	filter = 'DCTDecode',
	payload: Uint8Array = buildMinimalGrayJPEG(),
): Uint8Array<ArrayBuffer> {
	return buildClassicPDF(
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
				`/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /${filter}`,
				payload,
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
}

/** Builds a one-page PDF whose content stream is encoded under a filter no decoder reads. */
export function buildUnsupportedFilterPDF(filter = 'JBIG2Decode'): Uint8Array<ArrayBuffer> {
	return buildClassicPDF(
		[
			{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
			{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
			{
				id: 3,
				body: encodeASCIIBytes(
					'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
				),
			},
			buildPDFStreamObject(4, `/Filter /${filter}`, encodeASCIIBytes('BT (X) Tj ET')),
		],
		1,
	)
}

/** Creates a byte source of `size` bytes whose every read rejects with `error`. */
export function createFailingSource(error: unknown, size = 1024): PDFSourceInterface {
	return { size, read: () => Promise.reject(error) }
}

export async function deflateZlibWeb(input: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
	const stream = new CompressionStream('deflate')
	const writer = stream.writable.getWriter()
	const reader = stream.readable.getReader()
	const chunks: Uint8Array[] = []
	const writePromise = writer.write(new Uint8Array(input)).then(() => writer.close())
	for (let step = 0; step < 10_000; step += 1) {
		const next = await reader.read()
		if (next.done) break
		chunks.push(next.value)
	}
	await writePromise
	return joinPDFBytes(chunks)
}

export function buildXRefStreamPDF(
	objects: readonly PDFFixtureObject[],
	rootId: number,
	extraXRefEntries = '',
): Uint8Array<ArrayBuffer> {
	const header = encodeASCIIBytes('%PDF-1.5\n')
	const chunks: Uint8Array[] = [header]
	const offsets = new Map<number, number>()
	let pos = header.length
	for (let index = 0; index < objects.length; index += 1) {
		const obj = objects[index]
		if (obj === undefined) continue
		offsets.set(obj.id, pos)
		const open = encodeASCIIBytes(`${obj.id} 0 obj\n`)
		const close = encodeASCIIBytes('\nendobj\n')
		chunks.push(open, obj.body, close)
		pos += open.length + obj.body.length + close.length
	}
	const xrefId = objects.reduce((max, obj) => Math.max(max, obj.id), rootId) + 1
	const xrefOffset = pos
	offsets.set(xrefId, xrefOffset)
	const size = xrefId + 1
	const raw = new Uint8Array(size * 6)
	for (let id = 0; id < size; id += 1) {
		const row = id * 6
		const off = offsets.get(id)
		if (off === undefined) {
			raw[row] = 0
			raw[row + 5] = 255
		} else {
			raw[row] = 1
			raw[row + 1] = (off >>> 24) & 0xff
			raw[row + 2] = (off >>> 16) & 0xff
			raw[row + 3] = (off >>> 8) & 0xff
			raw[row + 4] = off & 0xff
			raw[row + 5] = 0
		}
	}
	const xrefBody = joinPDFBytes([
		encodeASCIIBytes(
			`<< /Type /XRef /Size ${size} /W [1 4 1] /Root ${rootId} 0 R ${extraXRefEntries}/Length ${raw.length} >>\nstream\n`,
		),
		raw,
		encodeASCIIBytes('\nendstream'),
	])
	chunks.push(encodeASCIIBytes(`${xrefId} 0 obj\n`), xrefBody, encodeASCIIBytes('\nendobj\n'))
	chunks.push(encodeASCIIBytes(`startxref\n${xrefOffset}\n%%EOF\n`))
	return joinPDFBytes(chunks)
}

export function buildObjStmPDF(): Uint8Array<ArrayBuffer> {
	const header = encodeASCIIBytes('%PDF-1.5\n')
	const embedded1 = '<< /Type /Catalog /Pages 2 0 R >>'
	const embedded2 = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'
	const embedded3 = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Contents 4 0 R >>'
	const headerPrefix = `1 0 2 ${embedded1.length + 1} 3 ${embedded1.length + 1 + embedded2.length + 1} `
	const stmPayload = encodeASCIIBytes(`${headerPrefix}${embedded1} ${embedded2} ${embedded3}`)
	const obj4Body = joinPDFBytes([
		encodeASCIIBytes('<< /Length 14 >>\nstream\nBT (OBJSTM) ET\nendstream'),
	])
	const obj5Body = joinPDFBytes([
		encodeASCIIBytes(
			`<< /Type /ObjStm /N 3 /First ${headerPrefix.length} /Length ${stmPayload.length} >>\nstream\n`,
		),
		stmPayload,
		encodeASCIIBytes('\nendstream'),
	])
	const off4 = header.length
	const obj4Chunk = joinPDFBytes([
		encodeASCIIBytes('4 0 obj\n'),
		obj4Body,
		encodeASCIIBytes('\nendobj\n'),
	])
	const off5 = off4 + obj4Chunk.length
	const obj5Chunk = joinPDFBytes([
		encodeASCIIBytes('5 0 obj\n'),
		obj5Body,
		encodeASCIIBytes('\nendobj\n'),
	])
	const xrefOffset = off5 + obj5Chunk.length
	const rows = new Uint8Array(7 * 6)
	rows[0] = 0
	rows[5] = 255
	// Object 1, 2, 3 compressed in ObjStm 5 at indices 0, 1, 2
	for (let idx = 0; idx < 3; idx += 1) {
		const base = (idx + 1) * 6
		rows[base] = 2
		rows[base + 4] = 5
		rows[base + 5] = idx
	}
	// Object 4 inuse at off4
	rows[24] = 1
	rows[25] = (off4 >>> 24) & 0xff
	rows[26] = (off4 >>> 16) & 0xff
	rows[27] = (off4 >>> 8) & 0xff
	rows[28] = off4 & 0xff
	// Object 5 inuse at off5
	rows[30] = 1
	rows[31] = (off5 >>> 24) & 0xff
	rows[32] = (off5 >>> 16) & 0xff
	rows[33] = (off5 >>> 8) & 0xff
	rows[34] = off5 & 0xff
	// Object 6 is XRef stream at xrefOffset
	rows[36] = 1
	rows[37] = (xrefOffset >>> 24) & 0xff
	rows[38] = (xrefOffset >>> 16) & 0xff
	rows[39] = (xrefOffset >>> 8) & 0xff
	rows[40] = xrefOffset & 0xff
	const xrefObj = joinPDFBytes([
		encodeASCIIBytes(
			`6 0 obj\n<< /Type /XRef /Size 7 /W [1 4 1] /Root 1 0 R /Length ${rows.length} >>\nstream\n`,
		),
		rows,
		encodeASCIIBytes('\nendstream\nendobj\n'),
	])
	return joinPDFBytes([
		header,
		obj4Chunk,
		obj5Chunk,
		xrefObj,
		encodeASCIIBytes(`startxref\n${xrefOffset}\n%%EOF\n`),
	])
}

export function createRangeFetchStub(options: RangeFetchStubOptions): typeof fetch {
	const mode = options.mode ?? 'range'
	const total = options.bytes.length
	return async (_input, init) => {
		const signal = init?.signal ?? undefined
		if (signal?.aborted === true) {
			throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
		}
		if (mode === 'ignore-range') {
			return new Response(new Uint8Array(options.bytes), { status: options.status ?? 200 })
		}
		const headers = new Headers(init?.headers)
		const rangeHeader = headers.get('range') ?? ''
		const match = /^bytes=(\d+)-(\d+)$/iu.exec(rangeHeader)
		if (match === null) {
			return new Response(null, { status: 416 })
		}
		const first = Number(match[1])
		const last = Math.min(total - 1, Number(match[2]))
		const slice = options.bytes.slice(first, last + 1)
		if (mode === 'bad-content-range') {
			return new Response(slice, {
				status: 206,
				headers: { 'content-range': `bytes ${first}-${last + 1}/${total}` },
			})
		}
		if (mode === 'short-body') {
			return new Response(slice.subarray(0, Math.max(0, slice.length - 1)), {
				status: 206,
				headers: { 'content-range': `bytes ${first}-${last}/${total}` },
			})
		}
		return new Response(slice, {
			status: 206,
			headers: { 'content-range': `bytes ${first}-${last}/${total}` },
		})
	}
}

/** Builds a stream whose `/Filter` is the named filter and whose `/DecodeParms` holds `parms`. */
export function buildFilteredStream(
	filter: string,
	raw: Uint8Array,
	parms?: ReadonlyMap<string, PDFObject>,
): PDFStream {
	return {
		category: 'stream',
		dictionary: new Map<string, PDFObject>([
			['Filter', { category: 'name', value: filter }],
			...(parms !== undefined ? [['DecodeParms', parms] as const] : []),
		]),
		raw: new Uint8Array(raw),
	}
}

export async function readPDFTextSample(source: PDFSourceInput): Promise<string> {
	const doc = await createPDFDocument(source)
	const page = await doc.page(0)
	return new TextDecoder().decode(await page.contents())
}

export function captureThrown(fn: () => unknown): unknown {
	try {
		fn()
		return undefined
	} catch (error) {
		return error
	}
}

export function asPDFMap(value: unknown): ReadonlyMap<string, unknown> {
	if (!(value instanceof Map)) throw new Error('Expected Map instance')
	return value
}

export function encodeLZWTest(bytes: Uint8Array, earlyChange: 0 | 1): Uint8Array<ArrayBuffer> {
	const table = new Map<string, number>()
	for (let i = 0; i < 256; i += 1) table.set(String.fromCharCode(i), i)
	const codes: Array<readonly [code: number, width: number]> = [[256, 9]]
	let nextCode = 258
	let codeBits = 9
	let current = ''
	for (let i = 0; i < bytes.length; i += 1) {
		const ch = String.fromCharCode(bytes[i] ?? 0)
		const combined = `${current}${ch}`
		if (table.has(combined)) {
			current = combined
		} else {
			const emitted = table.get(current)
			if (emitted !== undefined) codes.push([emitted, codeBits])
			if (nextCode < 4096) {
				table.set(combined, nextCode)
				nextCode += 1
			}
			if (codeBits < 12 && nextCode === (1 << codeBits) + 1 - earlyChange) {
				codeBits += 1
			}
			current = ch
		}
	}
	if (current.length > 0) {
		const last = table.get(current)
		if (last !== undefined) codes.push([last, codeBits])
	}
	codes.push([257, codeBits])
	const totalBits = codes.reduce((sum, entry) => sum + entry[1], 0)
	const out = new Uint8Array(Math.ceil(totalBits / 8))
	let bitPos = 0
	for (let index = 0; index < codes.length; index += 1) {
		const entry = codes[index]
		if (entry === undefined) continue
		const [code, width] = entry
		for (let b = width - 1; b >= 0; b -= 1) {
			if (((code >>> b) & 1) === 1) {
				const byteIdx = Math.floor(bitPos / 8)
				const bitIdx = 7 - (bitPos % 8)
				out[byteIdx] = (out[byteIdx] ?? 0) | (1 << bitIdx)
			}
			bitPos += 1
		}
	}
	return out
}

export function buildMinimalTrueTypeSFNT(): Uint8Array<ArrayBuffer> {
	const head = new Uint8Array(54)
	const headDv = new DataView(head.buffer)
	headDv.setUint16(18, 1000, false)
	headDv.setInt16(50, 0, false)

	const hhea = new Uint8Array(36)
	new DataView(hhea.buffer).setUint16(34, 2, false)

	const maxp = new Uint8Array(6)
	new DataView(maxp.buffer).setUint16(4, 2, false)

	const hmtx = new Uint8Array(8)
	const hmtxDv = new DataView(hmtx.buffer)
	hmtxDv.setUint16(0, 500, false)
	hmtxDv.setUint16(4, 700, false)

	// GID 1: 4-point contour (100,0)->(600,0)->(600,700)->(100,700)
	const glyf = new Uint8Array(34)
	const glyfDv = new DataView(glyf.buffer)
	glyfDv.setInt16(0, 1, false)
	glyfDv.setInt16(2, 100, false)
	glyfDv.setInt16(4, 0, false)
	glyfDv.setInt16(6, 600, false)
	glyfDv.setInt16(8, 700, false)
	glyfDv.setUint16(10, 3, false)
	glyfDv.setUint16(12, 0, false)
	glyf.set([1, 1, 1, 1], 14)
	glyfDv.setInt16(18, 100, false)
	glyfDv.setInt16(20, 500, false)
	glyfDv.setInt16(22, 0, false)
	glyfDv.setInt16(24, -500, false)
	glyfDv.setInt16(26, 0, false)
	glyfDv.setInt16(28, 0, false)
	glyfDv.setInt16(30, 700, false)
	glyfDv.setInt16(32, 0, false)

	const loca = new Uint8Array(6)
	const locaDv = new DataView(loca.buffer)
	locaDv.setUint16(0, 0, false)
	locaDv.setUint16(2, 0, false)
	locaDv.setUint16(4, 17, false)

	const cmap = new Uint8Array(44)
	const cmapDv = new DataView(cmap.buffer)
	cmapDv.setUint16(2, 1, false)
	cmapDv.setUint16(4, 3, false)
	cmapDv.setUint16(6, 1, false)
	cmapDv.setUint32(8, 12, false)
	cmapDv.setUint16(12, 4, false)
	cmapDv.setUint16(14, 32, false)
	cmapDv.setUint16(18, 4, false)
	cmapDv.setUint16(26, 65, false)
	cmapDv.setUint16(28, 0xffff, false)
	cmapDv.setUint16(32, 65, false)
	cmapDv.setUint16(34, 0xffff, false)
	cmapDv.setInt16(36, -64, false)
	cmapDv.setInt16(38, 1, false)
	cmapDv.setUint16(40, 0, false)
	cmapDv.setUint16(42, 0, false)

	const entries: ReadonlyArray<readonly [string, Uint8Array<ArrayBuffer>]> = [
		['cmap', cmap],
		['glyf', glyf],
		['head', head],
		['hhea', hhea],
		['hmtx', hmtx],
		['loca', loca],
		['maxp', maxp],
	]
	const headerSize = 12 + entries.length * 16
	const padded = entries.map(([tag, data]) => {
		const pad = (data.length + 3) & ~3
		const buf = new Uint8Array(pad)
		buf.set(data)
		return [tag, buf, data.length] as const
	})
	const total = headerSize + padded.reduce((sum, item) => sum + item[1].length, 0)
	const sfnt = new Uint8Array(total)
	const dv = new DataView(sfnt.buffer)
	dv.setUint32(0, 0x00010000, false)
	dv.setUint16(4, entries.length, false)
	let dataOff = headerSize
	for (let i = 0; i < padded.length; i += 1) {
		const item = padded[i]
		if (item === undefined) continue
		const [tag, buf, rawLen] = item
		const rec = 12 + i * 16
		for (let k = 0; k < 4; k += 1) sfnt[rec + k] = tag.charCodeAt(k)
		dv.setUint32(rec + 8, dataOff, false)
		dv.setUint32(rec + 12, rawLen, false)
		sfnt.set(buf, dataOff)
		dataOff += buf.length
	}
	return sfnt
}

export function buildMinimalCFFFont(): Uint8Array<ArrayBuffer> {
	const nameIndex = Uint8Array.of(0, 1, 1, 1, 2, 65)
	const cs0 = Uint8Array.of(14)
	const cs1 = Uint8Array.of(139, 139, 21, 248, 136, 6, 249, 80, 7, 252, 136, 6, 14)
	const csIndex = Uint8Array.of(
		0,
		2,
		1,
		1,
		1 + cs0.length,
		1 + cs0.length + cs1.length,
		...cs0,
		...cs1,
	)
	const charset = Uint8Array.of(0, 0, 34)
	const strIndex = Uint8Array.of(0, 0)
	const gsubrIndex = Uint8Array.of(0, 0)
	const topDict = Uint8Array.of(162, 15, 165, 17)
	const topIndex = Uint8Array.of(0, 1, 1, 1, 1 + topDict.length, ...topDict)
	const header = Uint8Array.of(1, 0, 4, 1)
	return joinPDFBytes([header, nameIndex, topIndex, strIndex, gsubrIndex, charset, csIndex])
}

export function buildMinimalGrayJPEG(): Uint8Array<ArrayBuffer> {
	return Uint8Array.of(
		0xff,
		0xd8,
		0xff,
		0xe0,
		0x00,
		0x10,
		0x4a,
		0x46,
		0x49,
		0x46,
		0x00,
		0x01,
		0x01,
		0x00,
		0x00,
		0x01,
		0x00,
		0x01,
		0x00,
		0x00,
		0xff,
		0xdb,
		0x00,
		0x43,
		0x00,
		...Array.from({ length: 64 }, () => 1),
		0xff,
		0xc0,
		0x00,
		0x0b,
		0x08,
		0x00,
		0x08,
		0x00,
		0x08,
		0x01,
		0x01,
		0x11,
		0x00,
		0xff,
		0xc4,
		0x00,
		0x14,
		0x00,
		0x01,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0xff,
		0xc4,
		0x00,
		0x14,
		0x10,
		0x01,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0xff,
		0xda,
		0x00,
		0x08,
		0x01,
		0x01,
		0x00,
		0x00,
		0x3f,
		0x00,
		0x00,
		0xff,
		0xd9,
	)
}

function paethPredictor(a: number, b: number, c: number): number {
	const p = a + b - c
	const pa = Math.abs(p - a)
	const pb = Math.abs(p - b)
	const pc = Math.abs(p - c)
	if (pa <= pb && pa <= pc) return a
	if (pb <= pc) return b
	return c
}

export function decodeRGB24PNGForTest(png: Uint8Array): {
	readonly width: number
	readonly height: number
	readonly pixels: Uint8Array<ArrayBuffer>
} {
	if (
		png[0] !== 137 ||
		png[1] !== 80 ||
		png[2] !== 78 ||
		png[3] !== 71 ||
		png[4] !== 13 ||
		png[5] !== 10 ||
		png[6] !== 26 ||
		png[7] !== 10
	) {
		throw new Error('Invalid PNG signature')
	}
	const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
	const idatParts: Uint8Array[] = []
	let pos = 8
	let width = 0
	let height = 0
	for (let step = 0; step < 10_000 && pos + 12 <= png.length; step += 1) {
		const len = dv.getUint32(pos, false)
		const tag = String.fromCharCode(
			png[pos + 4] ?? 0,
			png[pos + 5] ?? 0,
			png[pos + 6] ?? 0,
			png[pos + 7] ?? 0,
		)
		const data = png.subarray(pos + 8, pos + 8 + len)
		if (tag === 'IHDR') {
			const ihdrDv = new DataView(data.buffer, data.byteOffset, data.byteLength)
			width = ihdrDv.getUint32(0, false)
			height = ihdrDv.getUint32(4, false)
		} else if (tag === 'IDAT') {
			idatParts.push(data)
		}
		pos += 12 + len
		if (tag === 'IEND') break
	}
	const raw = new PDFStreamDecoder({
		limits: { ...PDF_DEFAULT_LIMIT_POLICY.stream, ratio: 10_000 },
	}).decode({
		category: 'stream',
		dictionary: new Map([['Filter', { category: 'name', value: 'FlateDecode' }]]),
		raw: new Uint8Array(joinPDFBytes(idatParts)),
	})
	const bpp = 3
	const stride = width * bpp
	const pixels = new Uint8Array(height * stride)
	for (let y = 0; y < height; y += 1) {
		const rowOffset = y * (1 + stride)
		const filter = raw[rowOffset] ?? 255
		const srcOffset = rowOffset + 1
		const dstOffset = y * stride
		const prevOffset = (y - 1) * stride
		if (filter === 0) {
			pixels.set(raw.subarray(srcOffset, srcOffset + stride), dstOffset)
		} else if (filter === 1) {
			for (let i = 0; i < stride; i += 1) {
				const rawByte = raw[srcOffset + i] ?? 0
				const left = i >= bpp ? (pixels[dstOffset + i - bpp] ?? 0) : 0
				pixels[dstOffset + i] = (rawByte + left) & 0xff
			}
		} else if (filter === 2) {
			for (let i = 0; i < stride; i += 1) {
				const rawByte = raw[srcOffset + i] ?? 0
				const up = y > 0 ? (pixels[prevOffset + i] ?? 0) : 0
				pixels[dstOffset + i] = (rawByte + up) & 0xff
			}
		} else if (filter === 3) {
			for (let i = 0; i < stride; i += 1) {
				const rawByte = raw[srcOffset + i] ?? 0
				const left = i >= bpp ? (pixels[dstOffset + i - bpp] ?? 0) : 0
				const up = y > 0 ? (pixels[prevOffset + i] ?? 0) : 0
				pixels[dstOffset + i] = (rawByte + ((left + up) >>> 1)) & 0xff
			}
		} else if (filter === 4) {
			for (let i = 0; i < stride; i += 1) {
				const rawByte = raw[srcOffset + i] ?? 0
				const left = i >= bpp ? (pixels[dstOffset + i - bpp] ?? 0) : 0
				const up = y > 0 ? (pixels[prevOffset + i] ?? 0) : 0
				const upLeft = y > 0 && i >= bpp ? (pixels[prevOffset + i - bpp] ?? 0) : 0
				pixels[dstOffset + i] = (rawByte + paethPredictor(left, up, upLeft)) & 0xff
			}
		} else {
			throw new Error(`Unsupported PNG filter type ${filter}`)
		}
	}
	return { width, height, pixels }
}

/** Builds a minimal baseline JPEG stream with configurable SOF dimensions, component count, sampling, and optional duplicate SOF0. */
export function buildSyntheticJPEGFrame(
	width: number,
	height: number,
	components: number,
	sampling = 0x11,
	duplicate = false,
): Uint8Array<ArrayBuffer> {
	const sofLength = 8 + components * 3
	const sof: number[] = [
		0xff,
		0xc0,
		(sofLength >>> 8) & 0xff,
		sofLength & 0xff,
		0x08,
		(height >>> 8) & 0xff,
		height & 0xff,
		(width >>> 8) & 0xff,
		width & 0xff,
		components & 0xff,
	]
	for (let idx = 0; idx < components; idx += 1) {
		sof.push(idx + 1, sampling & 0xff, 0x00)
	}
	const scanCount = Math.min(components, 4)
	const sosLength = 6 + scanCount * 2
	const sos: number[] = [0xff, 0xda, (sosLength >>> 8) & 0xff, sosLength & 0xff, scanCount & 0xff]
	for (let idx = 0; idx < scanCount; idx += 1) {
		sos.push(idx + 1, 0x00)
	}
	sos.push(0x00, 0x3f, 0x00)
	return Uint8Array.of(
		0xff,
		0xd8,
		0xff,
		0xdb,
		0x00,
		0x43,
		0x00,
		...Array.from({ length: 64 }, () => 1),
		...sof,
		...(duplicate ? sof : []),
		0xff,
		0xc4,
		0x00,
		0x14,
		0x00,
		0x01,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0xff,
		0xc4,
		0x00,
		0x14,
		0x10,
		0x01,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		0x00,
		...sos,
		0x00,
		0x00,
		0xff,
		0xd9,
	)
}

/** Builds an 8x8 solid-color baseline JPEG with exact per-channel byte values (0 or 128 or 255) and optional Adobe APP14 transform. */
export function buildSolidBaselineJPEG(
	channels: readonly number[],
	adobeTransform?: number,
): Uint8Array<ArrayBuffer> {
	const count = channels.length
	const qTable = new Uint8Array(64).fill(8)
	const sofLen = 8 + count * 3
	const sof: number[] = [0xff, 0xc0, (sofLen >>> 8) & 0xff, sofLen & 0xff, 8, 0, 8, 0, 8, count]
	for (let c = 0; c < count; c += 1) sof.push(c + 1, 0x11, 0)
	const app14: readonly number[] =
		adobeTransform === undefined
			? []
			: [0xff, 0xee, 0x00, 0x0e, 65, 100, 111, 98, 101, 0, 0, 100, 0, 0, 0, adobeTransform]
	// DC Huffman table: 1-bit code 0 -> cat 0 (diff 0 -> 128), 1-bit code 1 -> cat 8 (8 bits -> -255..+255).
	const dhtDC: readonly number[] = [
		0xff, 0xc4, 0x00, 0x15, 0x00, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8,
	]
	// AC Huffman table: 1-bit code 0 -> EOB (0x00).
	const dhtAC: readonly number[] = [
		0xff, 0xc4, 0x00, 0x14, 0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	]
	const sosLen = 6 + count * 2
	const sos: number[] = [0xff, 0xda, (sosLen >>> 8) & 0xff, sosLen & 0xff, count]
	for (let c = 0; c < count; c += 1) sos.push(c + 1, 0x00)
	sos.push(0x00, 0x3f, 0x00)
	const bits: number[] = []
	for (const val of channels) {
		const diff = val - 128
		if (diff === 0) {
			bits.push(0)
		} else {
			bits.push(1)
			const mag = diff > 0 ? Math.max(128, diff) : diff + 255
			for (let b = 7; b >= 0; b -= 1) bits.push((mag >>> b) & 1)
		}
		bits.push(0) // AC EOB
	}
	const entropy: number[] = []
	for (let i = 0; i < bits.length; i += 8) {
		let byte = 0
		for (let b = 0; b < 8; b += 1) byte = (byte << 1) | (bits[i + b] ?? 0)
		entropy.push(byte)
		if (byte === 0xff) entropy.push(0x00)
	}
	return Uint8Array.of(
		0xff,
		0xd8,
		...app14,
		0xff,
		0xdb,
		0x00,
		0x43,
		0x00,
		...qTable,
		...sof,
		...dhtDC,
		...dhtAC,
		...sos,
		...entropy,
		0xff,
		0xd9,
	)
}

/** Packs MSB-first variable-width LZW code sequences into a byte array. */
export function packLZWCodes(
	codes: ReadonlyArray<readonly [code: number, width: number]>,
): Uint8Array<ArrayBuffer> {
	const totalBits = codes.reduce((sum, [, width]) => sum + width, 0)
	const packed = new Uint8Array(Math.ceil(totalBits / 8))
	let outIdx = 0
	let bitBuf = 0
	let bitCount = 0
	for (let idx = 0; idx < codes.length; idx += 1) {
		const entry = codes[idx]
		if (entry === undefined) continue
		const [code, width] = entry
		bitBuf = (bitBuf << width) | code
		bitCount += width
		for (let remain = bitCount; remain >= 8; remain -= 8) {
			packed[outIdx] = (bitBuf >>> (remain - 8)) & 0xff
			outIdx += 1
			bitCount = remain - 8
		}
		bitBuf &= (1 << bitCount) - 1
	}
	if (bitCount > 0) {
		packed[outIdx] = (bitBuf << (8 - bitCount)) & 0xff
	}
	return packed
}

/** Yields one `PDFRasterStrip` asynchronously for streaming helper tests. */
export async function* singlePDFStripStream(
	strip: PDFRasterStrip,
): AsyncGenerator<PDFRasterStrip, void, undefined> {
	yield strip
}

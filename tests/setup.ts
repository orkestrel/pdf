import type { PDFSourceInput } from '@src/core'
import { encodeUTF8 } from '@orkestrel/codec'
import { openPDF } from '@src/core'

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

export async function readPDFTextSample(source: PDFSourceInput): Promise<string> {
	const doc = await openPDF(source)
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
			if (codeBits < 12 && nextCode === (1 << codeBits) - earlyChange) {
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

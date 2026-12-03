import {
	PDF_ERROR_CODES,
	PDF_JOB_REFUSAL_CODES,
	PDFError,
	parsePDFBox,
	parsePDFContentRange,
	parsePDFGlyphName,
	parsePDFHeader,
	parsePDFHexDigit,
	parsePDFJobRefusal,
	parsePDFLiteralString,
	parsePDFRangeResponse,
	parsePDFStartXRef,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { encodeASCIIBytes } from '../../setup.js'

describe('parsePDFContentRange', () => {
	it('parses a byte span and refuses inverted, absent, and out-of-size spans', () => {
		expect(parsePDFContentRange('bytes 0-99/1000')).toStrictEqual([0, 99, 1000])
		expect(parsePDFContentRange('bytes 200-100/1000')).toBeUndefined()
		expect(parsePDFContentRange('bytes 0-1000/1000')).toBeUndefined()
		expect(parsePDFContentRange(null)).toBeUndefined()
	})

	it('trims the header, ignores keyword case, and refuses another unit or non-numeric span', () => {
		expect(parsePDFContentRange(' BYTES 5-9/20 ')).toStrictEqual([5, 9, 20])
		expect(parsePDFContentRange('items 0-1/2')).toBeUndefined()
		expect(parsePDFContentRange('bytes a-b/c')).toBeUndefined()
		expect(parsePDFContentRange('bytes 0-1/*')).toBeUndefined()
	})
})

describe('parsePDFRangeResponse', () => {
	it('reads Content-Range only from a 206 response', () => {
		const ok = new Response(null, { status: 206, headers: { 'content-range': 'bytes 0-0/10' } })
		expect(parsePDFRangeResponse(ok)).toStrictEqual([0, 0, 10])
		expect(parsePDFRangeResponse(new Response(null, { status: 200 }))).toBeUndefined()
	})
})

describe('parsePDFLiteralString', () => {
	it('decodes escapes and nested parentheses and refuses an unclosed string', () => {
		expect(parsePDFLiteralString(encodeASCIIBytes('(a\\n(b))'), 0)).toStrictEqual([
			Uint8Array.of(97, 10, 40, 98, 41),
			8,
		])
		expect(parsePDFLiteralString(encodeASCIIBytes('(open'), 0)).toBeUndefined()
	})

	it('decodes octal escapes of one to three digits, control escapes, and line continuations', () => {
		expect(parsePDFLiteralString(encodeASCIIBytes('(\\101\\60\\7)'), 0)).toStrictEqual([
			Uint8Array.of(65, 48, 7),
			11,
		])
		expect(parsePDFLiteralString(encodeASCIIBytes('(\\r\\t\\b\\f\\q)'), 0)?.[0]).toStrictEqual(
			Uint8Array.of(13, 9, 8, 12, 113),
		)
		expect(parsePDFLiteralString(encodeASCIIBytes('(a\\\nb\\\r\nc\\\rd)'), 0)?.[0]).toStrictEqual(
			Uint8Array.of(97, 98, 99, 100),
		)
	})

	it('answers undefined for a string that ends inside an escape', () => {
		expect(parsePDFLiteralString(encodeASCIIBytes('(abc\\'), 0)).toBeUndefined()
	})
})

describe('parsePDFBox', () => {
	it('normalizes corner order and refuses a non-box value', () => {
		expect(parsePDFBox([612, 792, 0, 0])).toStrictEqual([0, 0, 612, 792])
		expect(parsePDFBox([0, 0, 1])).toBeUndefined()
		expect(parsePDFBox(null)).toBeUndefined()
		expect(parsePDFBox([0, 0, Number.NaN, 792])).toBeUndefined()
		expect(parsePDFBox([0, 0, 1, 2, 3])).toBeUndefined()
		expect(parsePDFBox([0, 0, 612, null])).toBeUndefined()
	})
})

describe('parsePDFHeader and parsePDFStartXRef', () => {
	it('reads the header version from the leading window and refuses a header past it', () => {
		expect(parsePDFHeader(encodeASCIIBytes('%PDF-1.7\n%bin'))).toBe('1.7')
		expect(parsePDFHeader(encodeASCIIBytes('junk %PDF-2.0'))).toBe('2.0')
		expect(parsePDFHeader(encodeASCIIBytes('not a pdf'))).toBeUndefined()
		expect(parsePDFHeader(encodeASCIIBytes(`${' '.repeat(2000)}%PDF-1.4`))).toBeUndefined()
	})

	it('reads the last startxref offset and refuses a window without one', () => {
		const twice = encodeASCIIBytes('startxref\n10\n%%EOF\nstartxref\n116\n%%EOF')
		expect(parsePDFStartXRef(twice)).toBe(116)
		expect(parsePDFStartXRef(encodeASCIIBytes('startxref\n10\n'))).toBeUndefined()
		expect(parsePDFStartXRef(encodeASCIIBytes('trailer only'))).toBeUndefined()
	})
})

describe('parsePDFGlyphName', () => {
	it('maps Adobe Glyph List names and drops a suffix after the first period', () => {
		expect(parsePDFGlyphName('A')).toBe(65)
		expect(parsePDFGlyphName('Euro')).toBe(0x20ac)
		expect(parsePDFGlyphName('one.oldstyle')).toBe(0x31)
	})

	it('reads the uni and u forms and refuses surrogates, out-of-range points, and other lengths', () => {
		expect(parsePDFGlyphName('uni20AC')).toBe(0x20ac)
		expect(parsePDFGlyphName('uni00e9')).toBe(0xe9)
		expect(parsePDFGlyphName('u1F600')).toBe(0x1f600)
		expect(parsePDFGlyphName('u10FFFF')).toBe(0x10ffff)
		expect(parsePDFGlyphName('u110000')).toBeUndefined()
		expect(parsePDFGlyphName('uniD800')).toBeUndefined()
		expect(parsePDFGlyphName('uDFFF')).toBeUndefined()
		expect(parsePDFGlyphName('uni20AC20AD')).toBeUndefined()
		expect(parsePDFGlyphName('u12')).toBeUndefined()
		expect(parsePDFGlyphName('g123')).toBeUndefined()
		expect(parsePDFGlyphName('')).toBeUndefined()
	})
})

describe('parsePDFHexDigit', () => {
	it('maps upper- and lowercase hex digits and refuses other bytes', () => {
		expect(parsePDFHexDigit(48)).toBe(0)
		expect(parsePDFHexDigit(70)).toBe(15)
		expect(parsePDFHexDigit(102)).toBe(15)
		expect(parsePDFHexDigit(71)).toBeUndefined()
		expect(parsePDFHexDigit(Number.NaN)).toBeUndefined()
	})
})

describe('parsePDFJobRefusal', () => {
	it.for(PDF_JOB_REFUSAL_CODES)('parses a %s error into a refusal', (code) => {
		expect(parsePDFJobRefusal('text', new PDFError(`Refused with ${code}.`, { code }))).toEqual({
			operation: 'text',
			code,
			message: `Refused with ${code}.`,
		})
	})

	it('answers undefined for ABORT and SOURCE errors, which the caller rethrows', () => {
		expect(parsePDFJobRefusal('count', new PDFError('Aborted.', { code: 'ABORT' }))).toBeUndefined()
		expect(parsePDFJobRefusal('count', new PDFError('Gone.', { code: 'SOURCE' }))).toBeUndefined()
		expect(
			PDF_ERROR_CODES.filter(
				(code) => parsePDFJobRefusal('count', new PDFError('x', { code })) === undefined,
			),
		).toEqual(['ABORT', 'SOURCE'])
	})

	it('answers undefined for a plain error, a look-alike, and a non-error', () => {
		expect(parsePDFJobRefusal('count', new Error('Encrypted.'))).toBeUndefined()
		expect(
			parsePDFJobRefusal('count', { name: 'PDFError', code: 'ENCRYPTED', message: 'Encrypted.' }),
		).toBeUndefined()
		expect(parsePDFJobRefusal('count', 'ENCRYPTED')).toBeUndefined()
		expect(parsePDFJobRefusal('count', undefined)).toBeUndefined()
	})
})

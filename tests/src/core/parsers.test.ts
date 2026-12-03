import {
	parsePDFBox,
	parsePDFContentRange,
	parsePDFHexDigit,
	parsePDFHexString,
	parsePDFLiteralString,
	parsePDFRangeResponse,
	parsePDFToken,
	parsePDFValue,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { asPDFMap, captureThrown, encodeASCIIBytes } from '../../setup.js'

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

describe('parsePDFHexDigit', () => {
	it('maps upper- and lowercase hex digits and refuses other bytes', () => {
		expect(parsePDFHexDigit(48)).toBe(0)
		expect(parsePDFHexDigit(70)).toBe(15)
		expect(parsePDFHexDigit(102)).toBe(15)
		expect(parsePDFHexDigit(71)).toBeUndefined()
		expect(parsePDFHexDigit(Number.NaN)).toBeUndefined()
	})
})

describe('parsePDFToken', () => {
	it('reads delimiters and regular tokens after whitespace and comments', () => {
		expect(parsePDFToken(encodeASCIIBytes('  % note\n<< /A'), 0)).toStrictEqual(['<<', 11])
		expect(parsePDFToken(encodeASCIIBytes('obj 1'), 0)).toStrictEqual(['obj', 3])
		expect(parsePDFToken(encodeASCIIBytes('   '), 0)).toBeUndefined()
	})

	it('reads the closing dictionary delimiter, a single delimiter, and a token that ends at a delimiter', () => {
		expect(parsePDFToken(encodeASCIIBytes('>> x'), 0)).toStrictEqual(['>>', 2])
		expect(parsePDFToken(encodeASCIIBytes('[1]'), 0)).toStrictEqual(['[', 1])
		expect(parsePDFToken(encodeASCIIBytes('/Name'), 0)).toStrictEqual(['/', 1])
		expect(parsePDFToken(encodeASCIIBytes('abc]'), 0)).toStrictEqual(['abc', 3])
		expect(parsePDFToken(encodeASCIIBytes('abc'), 3)).toBeUndefined()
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

describe('parsePDFHexString', () => {
	it('pads an odd digit count and refuses a non-hex digit with FORMAT', () => {
		expect(parsePDFHexString(encodeASCIIBytes('<41 4>'), 0)).toStrictEqual([
			Uint8Array.of(0x41, 0x40),
			6,
		])
		expect(parsePDFHexString(encodeASCIIBytes('<41'), 0)).toBeUndefined()
		expect(captureThrown(() => parsePDFHexString(encodeASCIIBytes('<4G>'), 0))).toMatchObject({
			code: 'FORMAT',
		})
	})

	it('skips embedded whitespace and accepts an empty string', () => {
		expect(parsePDFHexString(encodeASCIIBytes('<4 1\n42>'), 0)).toStrictEqual([
			Uint8Array.of(0x41, 0x42),
			8,
		])
		expect(parsePDFHexString(encodeASCIIBytes('<>'), 0)).toStrictEqual([new Uint8Array(0), 2])
	})
})

describe('parsePDFValue', () => {
	it('parses names, strings, arrays, booleans, null, and references inside a dictionary', () => {
		const sample = encodeASCIIBytes(
			'<< /Name /A#20B /Lit (hi\\050!\\051) /Hex <41424> /Arr [1 -2.5 true null 3 0 R] >>',
		)
		const parsed = parsePDFValue(sample)
		expect(parsed).toBeDefined()
		const map = asPDFMap(parsed?.[0])
		expect(map.get('Name')).toStrictEqual({ category: 'name', value: 'A B' })
		expect(map.get('Lit')).toStrictEqual(new Uint8Array([104, 105, 40, 33, 41]))
		expect(map.get('Hex')).toStrictEqual(new Uint8Array([0x41, 0x42, 0x40]))
		expect(map.get('Arr')).toStrictEqual([
			1,
			-2.5,
			true,
			null,
			{ category: 'ref', id: 3, generation: 0 },
		])
	})

	it('refuses nesting past the depth cap with LIMIT and answers undefined on truncation', () => {
		expect(captureThrown(() => parsePDFValue(encodeASCIIBytes('[[[1]]]'), 0, 1))).toMatchObject({
			code: 'LIMIT',
		})
		expect(parsePDFValue(encodeASCIIBytes('[1 2'))).toBeUndefined()
	})

	it('parses numbers, keeps an object number that is not followed by a reference, and answers undefined at the end', () => {
		expect(parsePDFValue(encodeASCIIBytes('42'))).toStrictEqual([42, 2])
		expect(parsePDFValue(encodeASCIIBytes('-7'))).toStrictEqual([-7, 2])
		expect(parsePDFValue(encodeASCIIBytes('.5'))).toStrictEqual([0.5, 2])
		expect(parsePDFValue(encodeASCIIBytes('12 0 obj'))).toStrictEqual([12, 2])
		expect(parsePDFValue(encodeASCIIBytes('false'))).toStrictEqual([false, 5])
		expect(parsePDFValue(encodeASCIIBytes('   '))).toBeUndefined()
		expect(parsePDFValue(encodeASCIIBytes('7'), 5)).toBeUndefined()
	})

	it('parses a nested dictionary and answers undefined for an unclosed dictionary', () => {
		const parsed = parsePDFValue(encodeASCIIBytes('<< /Inner << /K [1] >> >>'))
		const inner = asPDFMap(asPDFMap(parsed?.[0]).get('Inner'))
		expect(inner.get('K')).toStrictEqual([1])
		expect(parsePDFValue(encodeASCIIBytes('<< /A 1'))).toBeUndefined()
		expect(parsePDFValue(encodeASCIIBytes('<< /A'))).toBeUndefined()
	})

	it('refuses a non-name dictionary key and an unknown keyword with FORMAT', () => {
		expect(captureThrown(() => parsePDFValue(encodeASCIIBytes('<< 1 2 >>')))).toMatchObject({
			code: 'FORMAT',
			message: expect.stringContaining('Expected PDF name key'),
		})
		expect(captureThrown(() => parsePDFValue(encodeASCIIBytes('endobj')))).toMatchObject({
			code: 'FORMAT',
			message: expect.stringContaining('Unexpected PDF token "endobj"'),
		})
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

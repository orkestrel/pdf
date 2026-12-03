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
})

describe('parsePDFLiteralString', () => {
	it('decodes escapes and nested parentheses and refuses an unclosed string', () => {
		expect(parsePDFLiteralString(encodeASCIIBytes('(a\\n(b))'), 0)).toStrictEqual([
			Uint8Array.of(97, 10, 40, 98, 41),
			8,
		])
		expect(parsePDFLiteralString(encodeASCIIBytes('(open'), 0)).toBeUndefined()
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
})

describe('parsePDFBox', () => {
	it('normalizes corner order and refuses a non-box value', () => {
		expect(parsePDFBox([612, 792, 0, 0])).toStrictEqual([0, 0, 612, 792])
		expect(parsePDFBox([0, 0, 1])).toBeUndefined()
		expect(parsePDFBox(null)).toBeUndefined()
	})
})

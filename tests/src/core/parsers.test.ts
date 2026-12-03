import type { PDFObject } from '@src/core'
import {
	parsePDFBox,
	parsePDFCFFDict,
	parsePDFCFFIndex,
	parsePDFCFFReal,
	parsePDFCFFString,
	parsePDFContentArray,
	parsePDFContentRange,
	parsePDFContentTokens,
	parsePDFDecodeParms,
	parsePDFHeader,
	parsePDFHexBytes,
	parsePDFHexString,
	parsePDFIndirectObject,
	parsePDFInlineImage,
	parsePDFLiteralString,
	parsePDFObjectStreamSlices,
	parsePDFRangeResponse,
	parsePDFStartXRef,
	parsePDFToken,
	parsePDFToUnicodeCMap,
	parsePDFToUnicodeHex,
	parsePDFValue,
	parsePDFXRefStreamEntries,
	parsePDFXRefTable,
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

describe('parsePDFIndirectObject', () => {
	it('parses a value object and a stream object with the stream data offset', () => {
		const plain = parsePDFIndirectObject(encodeASCIIBytes('4 0 obj 42 endobj'))
		expect(plain).toMatchObject({ id: 4, generation: 0, value: 42, next: 17 })
		const text = '5 2 obj << /Length 3 >> stream\nabc\nendstream endobj'
		const stream = parsePDFIndirectObject(encodeASCIIBytes(text))
		expect(stream?.id).toBe(5)
		expect(stream?.generation).toBe(2)
		expect(stream?.stream).toBe(text.indexOf('abc'))
	})

	it('answers undefined when the buffer ends early and throws FORMAT on a bad header or keyword', () => {
		expect(parsePDFIndirectObject(encodeASCIIBytes('4 0 obj 42'))).toBeUndefined()
		expect(parsePDFIndirectObject(encodeASCIIBytes('4 0'))).toBeUndefined()
		expect(
			captureThrown(() => parsePDFIndirectObject(encodeASCIIBytes('x 0 obj 1 endobj'))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => parsePDFIndirectObject(encodeASCIIBytes('4 0 obj 42 endstream'))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => parsePDFIndirectObject(encodeASCIIBytes('5 0 obj << >> streamX'))),
		).toMatchObject({ code: 'FORMAT' })
	})
})

describe('parsePDFXRefTable', () => {
	it('parses subsections of in-use and free entries and the trailer dictionary', () => {
		const text =
			'xref\n0 2\n0000000000 65535 f \n0000000015 00000 n \n7 1\n0000000099 00002 n \ntrailer\n<< /Size 8 >>'
		const parsed = parsePDFXRefTable(encodeASCIIBytes(text))
		expect(parsed?.entries.get(0)).toStrictEqual({ category: 'free', next: 0, generation: 65535 })
		expect(parsed?.entries.get(1)).toStrictEqual({ category: 'inuse', offset: 15, generation: 0 })
		expect(parsed?.entries.get(7)).toStrictEqual({ category: 'inuse', offset: 99, generation: 2 })
		expect(parsed?.trailer.get('Size')).toBe(8)
	})

	it('walks thousands of subsections without recursing per subsection', () => {
		const body = Array.from({ length: 5000 }, (_, id) => `${id} 1\n0000000010 00000 n \n`).join('')
		const parsed = parsePDFXRefTable(encodeASCIIBytes(`xref\n${body}trailer\n<< /Size 5000 >>`))
		expect(parsed?.entries.size).toBe(5000)
	})

	it('answers undefined when truncated and throws FORMAT on a bad header, entry flag, or trailer', () => {
		expect(parsePDFXRefTable(encodeASCIIBytes('xref\n0 2\n0000000000 65535 f \n'))).toBeUndefined()
		expect(parsePDFXRefTable(encodeASCIIBytes('xref\n0 1\n0000000000 65535 f \n'))).toBeUndefined()
		expect(captureThrown(() => parsePDFXRefTable(encodeASCIIBytes('table')))).toMatchObject({
			code: 'FORMAT',
		})
		expect(
			captureThrown(() => parsePDFXRefTable(encodeASCIIBytes('xref\n0 1\n0000000000 65535 x \n'))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => parsePDFXRefTable(encodeASCIIBytes('xref\n0 0\ntrailer\n[1]'))),
		).toMatchObject({ code: 'FORMAT' })
	})
})

describe('parsePDFXRefStreamEntries', () => {
	it('reads free, in-use, and compressed entries by the /W widths', () => {
		const dict = new Map<string, PDFObject>([
			['W', [1, 2, 1]],
			['Size', 3],
		])
		const entries = parsePDFXRefStreamEntries(
			dict,
			Uint8Array.of(1, 0, 15, 0, 0, 0, 0, 255, 2, 0, 5, 3),
		)
		expect(entries.get(0)).toStrictEqual({ category: 'inuse', offset: 15, generation: 0 })
		expect(entries.get(1)).toStrictEqual({ category: 'free', next: 0, generation: 255 })
		expect(entries.get(2)).toStrictEqual({ category: 'compressed', stream: 5, index: 3 })
	})

	it('honors /Index and refuses bad /W, /Index, and short data with FORMAT', () => {
		const indexed = new Map<string, PDFObject>([
			['W', [1, 1, 0]],
			['Size', 20],
			['Index', [10, 1]],
		])
		expect(parsePDFXRefStreamEntries(indexed, Uint8Array.of(1, 9)).get(10)).toStrictEqual({
			category: 'inuse',
			offset: 9,
			generation: 0,
		})
		const noWidths = new Map<string, PDFObject>([['Size', 1]])
		expect(
			captureThrown(() => parsePDFXRefStreamEntries(noWidths, new Uint8Array(0))),
		).toMatchObject({
			code: 'FORMAT',
		})
		const odd = new Map<string, PDFObject>([
			['W', [1, 1, 0]],
			['Size', 3],
			['Index', [1]],
		])
		expect(captureThrown(() => parsePDFXRefStreamEntries(odd, new Uint8Array(0)))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => parsePDFXRefStreamEntries(indexed, Uint8Array.of(1)))).toMatchObject(
			{
				code: 'FORMAT',
			},
		)
	})
})

describe('parsePDFObjectStreamSlices', () => {
	it('slices each embedded object by its header offset', () => {
		const slices = parsePDFObjectStreamSlices(encodeASCIIBytes('10 0 11 5 true false'), 2, 10)
		expect(new TextDecoder().decode(slices.get(10))).toBe('true ')
		expect(new TextDecoder().decode(slices.get(11))).toBe('false')
	})

	it('refuses bad bounds, short headers, and non-integer entries with FORMAT', () => {
		const bytes = encodeASCIIBytes('10 0 11 5 true false')
		expect(captureThrown(() => parsePDFObjectStreamSlices(bytes, 2, 999))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => parsePDFObjectStreamSlices(bytes, 9, 10))).toMatchObject({
			code: 'FORMAT',
		})
		expect(
			captureThrown(() => parsePDFObjectStreamSlices(encodeASCIIBytes('1 0'), 2, 3)),
		).toMatchObject({ code: 'FORMAT', context: { index: 1, count: 2 } })
		expect(
			captureThrown(() => parsePDFObjectStreamSlices(encodeASCIIBytes('a b'), 1, 3)),
		).toMatchObject({ code: 'FORMAT' })
	})
})

describe('parsePDFHexBytes', () => {
	it('pairs hex digits, skips every other byte, and drops a trailing odd digit', () => {
		expect(parsePDFHexBytes(encodeASCIIBytes('41 42\n4'))).toStrictEqual(Uint8Array.of(65, 66))
		expect(parsePDFHexBytes(encodeASCIIBytes('zz'))).toStrictEqual(new Uint8Array(0))
	})
})

describe('parsePDFToUnicodeHex and parsePDFToUnicodeCMap', () => {
	it('decodes UTF-16BE hex units and a single short value', () => {
		expect(parsePDFToUnicodeHex('00480069')).toBe('Hi')
		expect(parsePDFToUnicodeHex('41')).toBe('A')
		expect(parsePDFToUnicodeHex('')).toBe('')
	})

	it('maps bfchar pairs and both bfrange forms', () => {
		const text = [
			'beginbfchar',
			'<01> <0041>',
			'endbfchar',
			'beginbfrange',
			'<10> <12> <0061>',
			'<20> <21> [<0058> <0059>]',
			'endbfrange',
		].join('\n')
		const map = parsePDFToUnicodeCMap(encodeASCIIBytes(text))
		expect(map.get(1)).toBe('A')
		expect([map.get(0x10), map.get(0x11), map.get(0x12)]).toStrictEqual(['a', 'b', 'c'])
		expect([map.get(0x20), map.get(0x21)]).toStrictEqual(['X', 'Y'])
		expect(parsePDFToUnicodeCMap(new Uint8Array(0)).size).toBe(0)
	})
})

describe('parsePDFCFFIndex, parsePDFCFFReal, parsePDFCFFDict, and parsePDFCFFString', () => {
	it('parses an INDEX into item slices and refuses truncated or malformed structures', () => {
		const parsed = parsePDFCFFIndex(Uint8Array.of(0, 1, 1, 1, 3, 65, 66), 0)
		expect(parsed?.[0]).toStrictEqual([Uint8Array.of(65, 66)])
		expect(parsed?.[1]).toBe(7)
		expect(parsePDFCFFIndex(Uint8Array.of(0, 0), 0)).toStrictEqual([[], 2])
		expect(parsePDFCFFIndex(Uint8Array.of(0), 0)).toBeUndefined()
		expect(parsePDFCFFIndex(Uint8Array.of(0, 1, 9, 1, 3), 0)).toBeUndefined()
		expect(parsePDFCFFIndex(Uint8Array.of(0, 1, 1, 1, 9, 65), 0)).toBeUndefined()
	})

	it('parses a binary-coded real and falls back to zero for unreadable digits', () => {
		expect(parsePDFCFFReal(Uint8Array.of(0x1e, 0x0a, 0x20, 0x5f), 0)).toStrictEqual([0.205, 4])
		expect(parsePDFCFFReal(Uint8Array.of(0x1e, 0xff), 0)).toStrictEqual([0, 2])
	})

	it('parses operands for one-byte, two-byte, and wide operators', () => {
		const dict = parsePDFCFFDict(
			Uint8Array.of(139, 17, 28, 0xff, 0xfe, 247, 10, 12, 7, 29, 0, 1, 0, 0, 30, 0x1a, 0x5f, 15),
		)
		expect(dict.get(17)).toStrictEqual([0])
		expect(dict.get((12 << 8) | 7)).toStrictEqual([-2, 118])
		expect(dict.get(15)).toStrictEqual([65_536, 1.5])
		expect(parsePDFCFFDict(new Uint8Array(0)).size).toBe(0)
	})

	it('names standard and custom strings and falls back to .notdef', () => {
		expect(parsePDFCFFString(1, [])).toBe('space')
		expect(parsePDFCFFString(391, ['Custom'])).toBe('Custom')
		expect(parsePDFCFFString(9999, [])).toBe('.notdef')
	})
})

describe('parsePDFContentArray, parsePDFInlineImage, and parsePDFContentTokens', () => {
	it('parses an array of strings, names, numbers, and nested arrays and refuses an unclosed one', () => {
		const parsed = parsePDFContentArray(encodeASCIIBytes('[(A) -20 <42> /N [1]]'), 0)
		expect(parsed?.[0]).toMatchObject({ category: 'array' })
		expect(parsed?.[0]).toHaveProperty('value.length', 5)
		expect(parsePDFContentArray(encodeASCIIBytes('[(A) 1'), 0)).toBeUndefined()
	})

	it('parses an inline image with abbreviated keys expanded and refuses a block without ID', () => {
		const bytes = encodeASCIIBytes('/W 1 /H 1 /CS /G /F [/Fl] ID \u0000 EI Q')
		const parsed = parsePDFInlineImage(bytes, 0)
		const token = parsed?.[0]
		expect(token?.category).toBe('image')
		const dictionary = asPDFMap(
			token !== undefined && 'dictionary' in token ? token.dictionary : undefined,
		)
		expect(dictionary.get('Width')).toBe(1)
		expect(dictionary.get('ColorSpace')).toStrictEqual({ category: 'name', value: 'DeviceGray' })
		expect(dictionary.get('Filter')).toStrictEqual([{ category: 'name', value: 'FlateDecode' }])
		expect(parsePDFInlineImage(encodeASCIIBytes('/W 1 /H 1'), 0)).toBeUndefined()
	})

	it('tokenizes operators, numbers, names, strings, dictionaries, and inline images in order', () => {
		const stream =
			'1 0 0 rg /F1 12 Tf (Hi) Tj <4142> Tj /OC << /A 1 >> BDC [1 2] TJ BI /W 1 ID x EI'
		const categories = parsePDFContentTokens(encodeASCIIBytes(stream)).map((t) => t.category)
		expect(categories).toStrictEqual([
			'number',
			'number',
			'number',
			'operator',
			'name',
			'number',
			'operator',
			'bytes',
			'operator',
			'bytes',
			'operator',
			'name',
			'dictionary',
			'operator',
			'array',
			'operator',
			'image',
		])
	})

	it('stops at a truncated string and tokenizes a long operand run without recursing', () => {
		expect(parsePDFContentTokens(encodeASCIIBytes('1 (open')).map((t) => t.category)).toStrictEqual(
			['number'],
		)
		const run = `${'7 '.repeat(20_000)}re`
		expect(parsePDFContentTokens(encodeASCIIBytes(run))).toHaveLength(20_001)
	})
})

describe('parsePDFContentArray nesting', () => {
	it('parses a 50 000 number array and refuses arrays nested past 16 levels without recursing deeply', () => {
		const flat = parsePDFContentArray(encodeASCIIBytes(`[${'1 '.repeat(50_000)}]`), 0)
		expect(flat?.[0]).toHaveProperty('value.length', 50_000)
		const shallow = `${'['.repeat(16)}${']'.repeat(16)}`
		expect(parsePDFContentArray(encodeASCIIBytes(shallow), 0)).toBeDefined()
		const deep = `${'['.repeat(200_000)}${']'.repeat(200_000)}`
		expect(parsePDFContentArray(encodeASCIIBytes(deep), 0)).toBeUndefined()
		expect(parsePDFContentTokens(encodeASCIIBytes(`${deep} 1 g`))).toHaveLength(0)
	})
})

describe('parsePDFDecodeParms', () => {
	it('keeps only the numeric predictor and LZW entries', () => {
		const parms = parsePDFDecodeParms(
			new Map<string, PDFObject>([
				['Predictor', 12],
				['Colors', 3],
				['BitsPerComponent', 8],
				['Columns', 4],
				['EarlyChange', 0],
				['Other', 9],
			]),
		)
		expect(parms).toStrictEqual({
			predictor: 12,
			colors: 3,
			bitsPerComponent: 8,
			columns: 4,
			earlyChange: 0,
		})
		expect(
			parsePDFDecodeParms(
				new Map<string, PDFObject>([['Predictor', { category: 'name', value: 'x' }]]),
			),
		).toStrictEqual({})
	})

	it('returns undefined for an absent or null entry and refuses a non-dictionary with FORMAT', () => {
		expect(parsePDFDecodeParms(undefined)).toBeUndefined()
		expect(parsePDFDecodeParms(null)).toBeUndefined()
		expect(captureThrown(() => parsePDFDecodeParms(5))).toMatchObject({ code: 'FORMAT' })
	})
})

describe('parsePDFValue long containers', () => {
	it('parses a 50 000 element array and a 5 000 entry dictionary without recursing per element', () => {
		const array = parsePDFValue(encodeASCIIBytes(`[${'1 '.repeat(50_000)}]`))?.[0]
		expect(Array.isArray(array) ? array.length : 0).toBe(50_000)
		const entries = Array.from({ length: 5000 }, (_, key) => `/K${key} ${key}`).join(' ')
		expect(asPDFMap(parsePDFValue(encodeASCIIBytes(`<< ${entries} >>`))?.[0]).size).toBe(5000)
	})
})

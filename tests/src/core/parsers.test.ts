import type { PDFObject } from '@src/core'
import {
	parsePDFContentRange,
	parseDecodeParms,
	parseObjStmSlices,
	parsePDFBox,
	parsePDFCFFFont,
	parsePDFColorSpace,
	parsePDFContentTokens,
	parsePDFHeader,
	parsePDFIndirectObject,
	parsePDFToUnicodeCMap,
	parsePDFTrueTypeFont,
	parsePDFValue,
	parsePDFRangeResponse,
	parseStartXRef,
	parseXRefStreamEntries,
	parseXRefTable,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	asPDFMap,
	buildMinimalCFFFont,
	buildMinimalTrueTypeSFNT,
	encodeASCIIBytes,
} from '../../setup.js'

describe('core PDF parsers', () => {
	it('parses HTTP Content-Range headers and 206 responses', () => {
		expect(parsePDFContentRange('bytes 0-99/1000')).toStrictEqual([0, 99, 1000])
		expect(parsePDFContentRange('bytes 200-100/1000')).toBeUndefined()
		expect(parsePDFContentRange(null)).toBeUndefined()
		const ok = new Response(null, { status: 206, headers: { 'content-range': 'bytes 0-0/10' } })
		expect(parsePDFRangeResponse(ok)).toStrictEqual([0, 0, 10])
		expect(parsePDFRangeResponse(new Response(null, { status: 200 }))).toBeUndefined()
	})

	it('parses PDF headers and the last startxref offset', () => {
		expect(parsePDFHeader(encodeASCIIBytes('%PDF-1.7\n'))).toBe('1.7')
		expect(parsePDFHeader(encodeASCIIBytes('NOT-PDF'))).toBeUndefined()
		expect(parseStartXRef(encodeASCIIBytes('startxref\n10\n%%EOF\nstartxref\n256\n%%EOF\n'))).toBe(
			256,
		)
	})

	it('parses PDF syntactic values, hex/literal strings, names, dicts, refs, and indirect objects', () => {
		const sample = encodeASCIIBytes(
			'<< /Name /A#20B /Lit (hi\\050!\\051) /Hex <41424> /Arr [1 -2.5 true null 3 0 R] >>',
		)
		const parsed = parsePDFValue(sample)
		expect(parsed).toBeDefined()
		const dict = parsed?.[0]
		expect(dict).toBeInstanceOf(Map)
		const map = asPDFMap(dict)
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
		const indirect = parsePDFIndirectObject(
			encodeASCIIBytes('7 0 obj\n<< /Length 3 >>\nstream\nabc\nendstream\nendobj'),
		)
		expect(indirect?.id).toBe(7)
		expect(indirect?.streamOffset).toBe(31)
	})

	it('parses classic xref tables, XRef streams, ObjStm slices, boxes, and decode params', () => {
		const classic = parseXRefTable(
			encodeASCIIBytes(
				'xref\n0 2\n0000000000 65535 f \n0000000015 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>',
			),
		)
		expect(classic?.entries.get(1)).toStrictEqual({ category: 'inuse', offset: 15, generation: 0 })
		const xrefEntries = parseXRefStreamEntries(
			new Map<string, PDFObject>([
				['Size', 2],
				['W', [1, 2, 1]],
			]),
			new Uint8Array([0, 0, 0, 255, 2, 0, 5, 1]),
		)
		expect(xrefEntries.get(1)).toStrictEqual({ category: 'compressed', streamId: 5, index: 1 })
		const slices = parseObjStmSlices(encodeASCIIBytes('10 0 11 3 42 99'), 2, 10)
		expect(new TextDecoder().decode(slices.get(10))).toBe('42 ')
		expect(new TextDecoder().decode(slices.get(11))).toBe('99')
		expect(parsePDFBox([612, 792, 0, 0])).toStrictEqual([0, 0, 612, 792])
		expect(
			parseDecodeParms(
				new Map([
					['Predictor', 12],
					['Colors', 3],
					['EarlyChange', 0],
				]),
			),
		).toStrictEqual({ predictor: 12, colors: 3, earlyChange: 0 })
	})

	it('parses ToUnicode CMaps, content stream tokens with inline images, ColorSpaces, TrueType, and CFF fonts', () => {
		const cmap = parsePDFToUnicodeCMap(
			encodeASCIIBytes(
				'beginbfchar\n<0003> <0020>\nendbfchar\nbeginbfrange\n<000A> <000B> <0030>\nendbfrange',
			),
		)
		expect(cmap.get(3)).toBe(' ')
		expect(cmap.get(10)).toBe('0')
		expect(cmap.get(11)).toBe('1')

		const tokens = parsePDFContentTokens(
			encodeASCIIBytes('q 1 0 0 1 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G ID \xff\nEI Q'),
		)
		expect(tokens.some((tok) => tok.category === 'inline-image')).toBe(true)
		expect(tokens.at(-1)).toStrictEqual({ category: 'op', value: 'Q' })

		const indexed = parsePDFColorSpace([
			{ category: 'name', value: 'Indexed' },
			{ category: 'name', value: 'DeviceRGB' },
			1,
			Uint8Array.of(255, 0, 0, 0, 255, 0),
		])
		expect(indexed.category).toBe('indexed')

		const tt = parsePDFTrueTypeFont(buildMinimalTrueTypeSFNT())
		expect(tt?.unitsPerEm).toBe(1000)
		expect(tt?.unicodeToGid.get(65)).toBe(1)

		const cff = parsePDFCFFFont(buildMinimalCFFFont())
		expect(cff?.glyphCount).toBe(2)
		expect(cff?.nameToGid.get('A')).toBe(1)
	})
})

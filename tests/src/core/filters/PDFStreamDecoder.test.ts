import type { PDFObject, PDFStream } from '@src/core'
import {
	createPDFDocument,
	isPDFError,
	PDF_DEFAULT_LIMIT_POLICY,
	PDFStreamDecoder,
} from '@src/core'
import { inflateNativeRaw } from '@orkestrel/image/server'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildFilteredStream,
	buildPDFStreamObject,
	captureThrown,
	deflateZlibWeb,
	encodeASCIIBytes,
	encodeLZWTest,
	packLZWCodes,
} from '../../../setup.js'

describe('PDFStreamDecoder', () => {
	const decoder = new PDFStreamDecoder({ limits: PDF_DEFAULT_LIMIT_POLICY.stream })

	it('holds the caps it was created with', () => {
		expect(decoder.limits).toStrictEqual(PDF_DEFAULT_LIMIT_POLICY.stream)
	})

	it('inflates stored, fixed, and dynamic zlib streams', async () => {
		const stored = Uint8Array.of(0x78, 0x01, 1, 2, 0, 0xfd, 0xff, 7, 9)
		expect(decoder.decode(buildFilteredStream('FlateDecode', stored))).toStrictEqual(
			Uint8Array.of(7, 9),
		)
		const payload = encodeASCIIBytes('Orkestrel PDF M1 '.repeat(128))
		const compressed = await deflateZlibWeb(payload)
		expect(decoder.decode(buildFilteredStream('Fl', compressed))).toStrictEqual(payload)
	})

	it('refuses with LIMIT mid-stream when output passes the byte or ratio cap', async () => {
		const compressed = await deflateZlibWeb(new Uint8Array(512 * 1024))
		const byteErr = captureThrown(() =>
			new PDFStreamDecoder({
				limits: { ...PDF_DEFAULT_LIMIT_POLICY.stream, bytes: 32_768 },
			}).decode(buildFilteredStream('FlateDecode', compressed)),
		)
		expect(isPDFError(byteErr)).toBe(true)
		expect(byteErr).toMatchObject({ code: 'LIMIT' })
		const ratioErr = captureThrown(() =>
			new PDFStreamDecoder({
				limits: { bytes: 64 * 1024 * 1024, ratio: 10, floor: 1024 },
			}).decode(buildFilteredStream('FlateDecode', compressed)),
		)
		expect(isPDFError(ratioErr)).toBe(true)
		expect(ratioErr).toMatchObject({ code: 'LIMIT' })
	})

	it('refuses an unfiltered stream larger than the byte cap', () => {
		const error = captureThrown(() =>
			new PDFStreamDecoder({ limits: { ...PDF_DEFAULT_LIMIT_POLICY.stream, bytes: 2 } }).decode({
				category: 'stream',
				dictionary: new Map(),
				raw: new Uint8Array(3),
			}),
		)
		expect(error).toMatchObject({ code: 'LIMIT' })
	})

	it('decodes ASCIIHexDecode, ASCII85Decode, and LZWDecode with EarlyChange 1 and 0', () => {
		expect(
			decoder.decode(buildFilteredStream('ASCIIHexDecode', encodeASCIIBytes('48 65 6c 6c 6f>'))),
		).toStrictEqual(encodeASCIIBytes('Hello'))
		expect(
			decoder.decode(buildFilteredStream('ASCII85Decode', encodeASCIIBytes('87cURD]j~>'))),
		).toStrictEqual(encodeASCIIBytes('Hello '))
		expect(decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('z~>')))).toStrictEqual(
			new Uint8Array([0, 0, 0, 0]),
		)
		const lzwSource = Uint8Array.from(
			{ length: 1500 },
			(_, index) => (index * 13 + (index >>> 4)) & 255,
		)
		expect(
			decoder.decode(buildFilteredStream('LZWDecode', encodeLZWTest(lzwSource, 1))),
		).toStrictEqual(lzwSource)
		expect(
			decoder.decode(
				buildFilteredStream('LZW', encodeLZWTest(lzwSource, 0), new Map([['EarlyChange', 0]])),
			),
		).toStrictEqual(lzwSource)
	})

	it('refuses an invalid ASCIIHexDecode digit with FORMAT', () => {
		const error = captureThrown(() =>
			decoder.decode(buildFilteredStream('AHx', encodeASCIIBytes('4G>'))),
		)
		expect(error).toMatchObject({ code: 'FORMAT' })
	})

	it('chains a multi-filter pipeline in order', () => {
		const stream: PDFStream = {
			category: 'stream',
			dictionary: new Map<string, PDFObject>([
				[
					'Filter',
					[
						{ category: 'name', value: 'ASCII85Decode' },
						{ category: 'name', value: 'ASCIIHexDecode' },
					],
				],
			]),
			raw: encodeASCIIBytes('0etOA2)[~>'),
		}
		expect(decoder.decode(stream)).toStrictEqual(Uint8Array.of(0x12, 0x34, 0x56))
	})

	it('applies PNG predictors 10 to 15 and the TIFF predictor 2', async () => {
		const pngEncoded = Uint8Array.of(0, 1, 2, 1, 3, 1, 2, 1, 1, 3, 1, 1, 4, 1, 1)
		const png = new Map<string, PDFObject>([
			['Predictor', 15],
			['Colors', 1],
			['BitsPerComponent', 8],
			['Columns', 2],
		])
		expect(
			decoder.decode(buildFilteredStream('FlateDecode', await deflateZlibWeb(pngEncoded), png)),
		).toStrictEqual(Uint8Array.of(1, 2, 3, 4, 4, 5, 3, 5, 4, 6))
		const tiff = new Map<string, PDFObject>([
			['Predictor', 2],
			['Colors', 3],
			['BitsPerComponent', 8],
			['Columns', 2],
		])
		expect(
			decoder.decode(
				buildFilteredStream(
					'FlateDecode',
					await deflateZlibWeb(Uint8Array.of(10, 20, 30, 5, 250, 1)),
					tiff,
				),
			),
		).toStrictEqual(Uint8Array.of(10, 20, 30, 15, 14, 31))
	})

	it('refuses an unknown filter and an unknown predictor with UNSUPPORTED', async () => {
		expect(
			captureThrown(() => decoder.decode(buildFilteredStream('JBIG2Decode', new Uint8Array(1)))),
		).toMatchObject({ code: 'UNSUPPORTED' })
		const bad = new Map<string, PDFObject>([['Predictor', 7]])
		const compressed = await deflateZlibWeb(Uint8Array.of(1))
		expect(
			captureThrown(() => decoder.decode(buildFilteredStream('FlateDecode', compressed, bad))),
		).toMatchObject({ code: 'UNSUPPORTED' })
	})

	it('refuses invalid RFC 1950 zlib headers including CINFO past 7, FDICT, and truncated deflate streams with FORMAT', () => {
		// 0x88 has CINFO=8 (> 7) and CM=8; (0x88 * 256 + 0x1c) % 31 === 0 with FDICT clear.
		const overWindow = captureThrown(() =>
			decoder.decode(buildFilteredStream('FlateDecode', Uint8Array.of(0x88, 0x1c, 0x03, 0x00))),
		)
		expect(isPDFError(overWindow)).toBe(true)
		expect(overWindow).toMatchObject({ code: 'FORMAT' })

		// 0x78 0x3f has valid checksum mod 31 but sets FDICT (bit 5).
		const presetDict = captureThrown(() =>
			decoder.decode(buildFilteredStream('FlateDecode', Uint8Array.of(0x78, 0x3f, 0x03, 0x00))),
		)
		expect(isPDFError(presetDict)).toBe(true)
		expect(presetDict).toMatchObject({ code: 'FORMAT' })

		// Valid zlib header followed by a truncated deflate block.
		const truncated = captureThrown(() =>
			decoder.decode(buildFilteredStream('FlateDecode', Uint8Array.of(0x78, 0x01, 0x00))),
		)
		expect(isPDFError(truncated)).toBe(true)
		expect(truncated).toMatchObject({ code: 'FORMAT' })
	})

	it('decodes independent ISO 32000-1 hand-packed LZW vectors across 9->10 and 10->11 bit boundaries for EarlyChange 1 and 0', () => {
		for (const earlyChange of [1, 0] as const) {
			// Per ISO 32000-1 §7.4.4.2: decoder table starts at nextCode=258 and bumps after adding entry
			// (1 << codeBits) - 1 - earlyChange, that is after 254 (EC=1) or 255 (EC=0) 9-bit codes,
			// then after 512 10-bit codes (crossing 1023/1024) into 11-bit codes.
			const nineCount = earlyChange === 1 ? 254 : 255
			const tenCount = 512
			const elevenLiterals = [65, 66, 67, 68]
			const codeList: Array<readonly [code: number, width: number]> = [[256, 9]]
			const expected: number[] = []
			for (let i = 0; i < nineCount; i += 1) {
				const lit = (i * 7 + 13) & 255
				codeList.push([lit, 9])
				expected.push(lit)
			}
			for (let i = 0; i < tenCount; i += 1) {
				const lit = (i * 11 + 29) & 255
				codeList.push([lit, 10])
				expected.push(lit)
			}
			for (const lit of elevenLiterals) {
				codeList.push([lit, 11])
				expected.push(lit)
			}
			codeList.push([257, 11])
			const packed = packLZWCodes(codeList)
			const parms = new Map<string, PDFObject>([['EarlyChange', earlyChange]])
			const decoded = decoder.decode(buildFilteredStream('LZWDecode', packed, parms))
			expect(decoded).toStrictEqual(Uint8Array.from(expected))
		}
	})

	it('enforces a single pipelineLimit across multi-filter chains and caps chain length at 8', async () => {
		// 2-stage Flate bomb: 2 MB zeros -> ~2 KiB -> ~45 bytes; pipelineLimit (~90 KiB) stops it,
		// whereas per-stage recomputation (~2 KiB * 2000 = 4 MB) would allow the full 2 MB expansion.
		const stage1 = await deflateZlibWeb(new Uint8Array(2_000_000))
		const stage2 = await deflateZlibWeb(stage1)
		const bombDecoder = new PDFStreamDecoder({
			limits: { bytes: 10_000_000, ratio: 2000, floor: 1024 },
		})
		const bombStream: PDFStream = {
			category: 'stream',
			dictionary: new Map<string, PDFObject>([
				[
					'Filter',
					[
						{ category: 'name', value: 'FlateDecode' },
						{ category: 'name', value: 'FlateDecode' },
					],
				],
			]),
			raw: stage2,
		}
		expect(captureThrown(() => bombDecoder.decode(bombStream))).toMatchObject({ code: 'LIMIT' })

		// 9-stage filter chain refused with LIMIT.
		const deepChain: PDFStream = {
			category: 'stream',
			dictionary: new Map<string, PDFObject>([
				[
					'Filter',
					Array.from({ length: 9 }, () => ({ category: 'name' as const, value: 'ASCIIHexDecode' })),
				],
			]),
			raw: encodeASCIIBytes('41>'),
		}
		expect(captureThrown(() => decoder.decode(deepChain))).toMatchObject({ code: 'LIMIT' })
	})

	it('uses an injected inflate function with parity, zlib header checks, bomb limits, and non-function refusal', async () => {
		expect(
			captureThrown(
				() =>
					new PDFStreamDecoder({
						limits: PDF_DEFAULT_LIMIT_POLICY.stream,
						...JSON.parse('{"inflate":"not-a-function"}'),
					}),
			),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(
				() =>
					new PDFStreamDecoder({
						limits: PDF_DEFAULT_LIMIT_POLICY.stream,
						...Object.fromEntries([['limits', {}]]),
					}),
			),
		).toMatchObject({ code: 'FORMAT' })

		const nativeDecoder = new PDFStreamDecoder({
			limits: PDF_DEFAULT_LIMIT_POLICY.stream,
			inflate: (bytes, limit) => inflateNativeRaw(bytes, { limit }),
		})
		const stored = Uint8Array.of(0x78, 0x01, 1, 2, 0, 0xfd, 0xff, 7, 9)
		expect(nativeDecoder.decode(buildFilteredStream('FlateDecode', stored))).toStrictEqual(
			decoder.decode(buildFilteredStream('FlateDecode', stored)),
		)

		const payload = encodeASCIIBytes('Native inflate parity '.repeat(128))
		const compressed = await deflateZlibWeb(payload)
		expect(nativeDecoder.decode(buildFilteredStream('FlateDecode', compressed))).toStrictEqual(
			decoder.decode(buildFilteredStream('FlateDecode', compressed)),
		)

		// Invalid RFC 1950 header is still refused before calling the injected inflater.
		const calls: number[] = []
		const guardedDecoder = new PDFStreamDecoder({
			limits: PDF_DEFAULT_LIMIT_POLICY.stream,
			inflate: (bytes, limit) => {
				calls.push(limit)
				return inflateNativeRaw(bytes, { limit })
			},
		})
		expect(
			captureThrown(() =>
				guardedDecoder.decode(
					buildFilteredStream('FlateDecode', Uint8Array.of(0x88, 0x1c, 0x03, 0x00)),
				),
			),
		).toMatchObject({ code: 'FORMAT' })
		expect(calls).toEqual([])

		// Bomb expansion exceeds limit and maps ImageError LIMIT -> PDFError LIMIT.
		const bomb = await deflateZlibWeb(new Uint8Array(512 * 1024))
		const cappedNative = new PDFStreamDecoder({
			limits: { ...PDF_DEFAULT_LIMIT_POLICY.stream, bytes: 32_768 },
			inflate: (bytes, limit) => inflateNativeRaw(bytes, { limit }),
		})
		expect(
			captureThrown(() => cappedNative.decode(buildFilteredStream('FlateDecode', bomb))),
		).toMatchObject({
			code: 'LIMIT',
		})

		// A custom inflater returning more than limit bytes is refused with LIMIT.
		const overReturning = new PDFStreamDecoder({
			limits: { bytes: 4, ratio: 10, floor: 4 },
			inflate: () => new Uint8Array(8),
		})
		expect(
			captureThrown(() => overReturning.decode(buildFilteredStream('FlateDecode', stored))),
		).toMatchObject({ code: 'LIMIT' })

		// A custom inflater returning non-byte values or throwing plain errors is refused with FORMAT.
		const arrayReturning = new PDFStreamDecoder({
			limits: PDF_DEFAULT_LIMIT_POLICY.stream,
			...Object.fromEntries([['inflate', () => []]]),
		})
		const arrayErr = captureThrown(() =>
			arrayReturning.decode(buildFilteredStream('FlateDecode', stored)),
		)
		expect(isPDFError(arrayErr)).toBe(true)
		expect(arrayErr).toMatchObject({ code: 'FORMAT' })

		const undefinedReturning = new PDFStreamDecoder({
			limits: PDF_DEFAULT_LIMIT_POLICY.stream,
			...Object.fromEntries([['inflate', () => undefined]]),
		})
		const undefinedErr = captureThrown(() =>
			undefinedReturning.decode(buildFilteredStream('FlateDecode', stored)),
		)
		expect(isPDFError(undefinedErr)).toBe(true)
		expect(undefinedErr).toMatchObject({ code: 'FORMAT' })

		const throwingInflater = new PDFStreamDecoder({
			limits: PDF_DEFAULT_LIMIT_POLICY.stream,
			inflate: () => {
				throw new Error('boom')
			},
		})
		const thrownErr = captureThrown(() =>
			throwingInflater.decode(buildFilteredStream('FlateDecode', stored)),
		)
		expect(isPDFError(thrownErr)).toBe(true)
		expect(thrownErr).toMatchObject({
			code: 'FORMAT',
			cause: expect.objectContaining({ message: 'boom' }),
		})
	})

	it('accepts stream.floor: 0 directly and through createPDFDocument FlateDecode resolution', async () => {
		const payload = encodeASCIIBytes('Hello floor zero')
		const compressed = await deflateZlibWeb(payload)
		const floorZeroDecoder = new PDFStreamDecoder({
			limits: { bytes: 1024, ratio: 10, floor: 0 },
		})
		expect(floorZeroDecoder.decode(buildFilteredStream('FlateDecode', compressed))).toStrictEqual(
			payload,
		)

		const flatePdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', compressed),
			],
			1,
		)
		const doc = await createPDFDocument(flatePdf, { limits: { stream: { floor: 0 } } })
		const page = await doc.page(0)
		expect(await page.contents()).toStrictEqual(payload)
	})

	it('decodes ASCIIHexDecode odd nibbles, whitespace, and exact limit boundaries without array churn', () => {
		const paddedHex = decoder.decode(
			buildFilteredStream('ASCIIHexDecode', encodeASCIIBytes(' \t\r\n4 8\x00656C 6c 6F A>ignored')),
		)
		expect(paddedHex).toStrictEqual(Uint8Array.of(0x48, 0x65, 0x6c, 0x6c, 0x6f, 0xa0))

		const exactDecoder = new PDFStreamDecoder({ limits: { bytes: 3, ratio: 10, floor: 3 } })
		expect(
			exactDecoder.decode(buildFilteredStream('AHx', encodeASCIIBytes('0102A>'))),
		).toStrictEqual(Uint8Array.of(1, 2, 0xa0))
		expect(
			captureThrown(() =>
				exactDecoder.decode(buildFilteredStream('AHx', encodeASCIIBytes('0102030>'))),
			),
		).toMatchObject({ code: 'LIMIT' })
	})

	it('decodes ASCII85Decode full, z-shortcut, and partial final tuples with FORMAT and LIMIT checks', () => {
		// 2-digit, 3-digit, 4-digit partial tuples and multi-tuple with 'z' shortcut.
		expect(
			decoder.decode(
				buildFilteredStream(
					'A85',
					encodeASCIIBytes(
						"z\n9jqo^BlbD-BleB1DJ+*+F(f,q/0JhKF<GL>Cj@.4Gp$d7F!,L7@<6@)/0JDEF<G%<+EV:2F!,O<DJ+*.@<*K0@<6L(Df-\\0Ec5e;DffZ(EZee.Bl.9pF\"AGXBPCsi+DGm>@3BB/F*&OCAfu2/AKYi(DIb:@FD,*)+C]U=@3BN#EcYf8ATD3s@q?d$AftVqCh[NqF<G:8+EV:.+Cf>-FD5W8ARlolDIal(DId<j@<?3r@:F%a+D58'ATD4$Bl@l3De:,-DJs`8ARoFb/0JMK@qB4^F!,R<AKZ&-DfTqBG%G>uD.RTpAKYo'+CT/5+Cei#DII?(E,9)oF*2M7/c~>ignored",
					),
				),
			),
		).toStrictEqual(
			Uint8Array.of(
				0,
				0,
				0,
				0,
				...encodeASCIIBytes(
					'Man is distinguished, not only by his reason, but by this singular passion from other animals, which is a lust of the mind, that by a perseverance of delight in the continued and indefatigable generation of knowledge, exceeds the short vehemence of any carnal pleasure.',
				),
			),
		)
		// 2-digit -> 1 byte, 3-digit -> 2 bytes, 4-digit -> 3 bytes
		expect(decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('87~>')))).toStrictEqual(
			Uint8Array.of(72),
		)
		expect(decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('87c~>')))).toStrictEqual(
			Uint8Array.of(72, 101),
		)
		expect(decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('87cU~>')))).toStrictEqual(
			Uint8Array.of(72, 101, 108),
		)
		// Refusals: dangling single digit, z inside partial tuple, invalid char after ~, tuple overflow, and LIMIT.
		expect(
			captureThrown(() => decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('8~>')))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('8z~>')))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('87~x>')))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => decoder.decode(buildFilteredStream('A85', encodeASCIIBytes('s8W-"~>')))),
		).toMatchObject({ code: 'FORMAT' })
		const tight = new PDFStreamDecoder({ limits: { bytes: 4, ratio: 10, floor: 4 } })
		expect(tight.decode(buildFilteredStream('A85', encodeASCIIBytes('z~>')))).toStrictEqual(
			Uint8Array.of(0, 0, 0, 0),
		)
		expect(
			captureThrown(() => tight.decode(buildFilteredStream('A85', encodeASCIIBytes('z87~>')))),
		).toMatchObject({ code: 'LIMIT' })
	})
})

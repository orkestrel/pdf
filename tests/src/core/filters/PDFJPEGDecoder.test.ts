import type { PDFJPEGDecoderInterface } from '@src/core'
import { PDF_DEFAULT_LIMIT_POLICY, PDFJPEGDecoder } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildMinimalGrayJPEG, buildSyntheticJPEGFrame, captureThrown } from '../../../setup.js'

describe('PDFJPEGDecoder', () => {
	it('decodes baseline grayscale JPEG bytes into an opaque RGB24 buffer', () => {
		const jpeg = buildMinimalGrayJPEG()
		const decoder: PDFJPEGDecoderInterface = new PDFJPEGDecoder(jpeg)
		const decoded = decoder.decode()
		expect(decoded.width).toBe(8)
		expect(decoded.height).toBe(8)
		expect(decoded.rgb.length).toBe(8 * 8 * 3)
		expect(decoded.rgb[0]).toBe(128)
	})

	it('decodes valid 3-component YCbCr and 4-component CMYK JPEGs cleanly', () => {
		const ycbcr = new PDFJPEGDecoder(buildSyntheticJPEGFrame(8, 8, 3)).decode()
		expect(ycbcr.width).toBe(8)
		expect(ycbcr.height).toBe(8)
		expect(ycbcr.rgb.length).toBe(8 * 8 * 3)
		expect(Array.from(ycbcr.rgb.subarray(0, 3))).toStrictEqual([128, 128, 128])

		const cmyk = new PDFJPEGDecoder(buildSyntheticJPEGFrame(8, 8, 4)).decode()
		expect(cmyk.width).toBe(8)
		expect(cmyk.height).toBe(8)
		expect(cmyk.rgb.length).toBe(8 * 8 * 3)
		expect(Array.from(cmyk.rgb.subarray(0, 3))).toStrictEqual([64, 64, 64])
	})

	it('throws FORMAT when SOI marker or frame header is missing', () => {
		const badHeader = captureThrown(() => new PDFJPEGDecoder(Uint8Array.of(0, 1, 2, 3)).decode())
		expect(badHeader).toMatchObject({ code: 'FORMAT' })
		const emptyFrame = captureThrown(() =>
			new PDFJPEGDecoder(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)).decode(),
		)
		expect(emptyFrame).toMatchObject({ code: 'FORMAT' })
	})

	it('throws FORMAT on duplicate SOF, zero dimensions, or more than 4 components', () => {
		const duplicate = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(8, 8, 1, 0x11, true)).decode(),
		)
		expect(duplicate).toMatchObject({ code: 'FORMAT' })

		const zeroWidth = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(0, 8, 1)).decode(),
		)
		expect(zeroWidth).toMatchObject({ code: 'FORMAT' })

		const zeroHeight = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(8, 0, 1)).decode(),
		)
		expect(zeroHeight).toMatchObject({ code: 'FORMAT' })

		const zeroComponents = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(8, 8, 0)).decode(),
		)
		expect(zeroComponents).toMatchObject({ code: 'FORMAT' })

		const fiveComponents = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(8, 8, 5)).decode(),
		)
		expect(fiveComponents).toMatchObject({ code: 'FORMAT' })
	})

	it('throws LIMIT before allocating on oversized SOF dimensions or buffer budgets', () => {
		const maxSOF = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(65_535, 65_535, 4)).decode(),
		)
		expect(maxSOF).toMatchObject({
			code: 'LIMIT',
			context: { width: 65_535, height: 65_535, limit: PDF_DEFAULT_LIMIT_POLICY.extent },
		})

		const overExtentWidth = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(20_001, 1, 1)).decode(),
		)
		expect(overExtentWidth).toMatchObject({
			code: 'LIMIT',
			context: { width: 20_001, height: 1, limit: PDF_DEFAULT_LIMIT_POLICY.extent },
		})

		const overExtentHeight = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(1, 20_001, 1)).decode(),
		)
		expect(overExtentHeight).toMatchObject({
			code: 'LIMIT',
			context: { width: 1, height: 20_001, limit: PDF_DEFAULT_LIMIT_POLICY.extent },
		})

		const overRGBLimit = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(5000, 5000, 1)).decode(),
		)
		expect(overRGBLimit).toMatchObject({
			code: 'LIMIT',
			context: {
				width: 5000,
				height: 5000,
				bytes: 5000 * 5000 * 3,
				limit: PDF_DEFAULT_LIMIT_POLICY.stream.bytes,
			},
		})

		const overCoeffLimit = captureThrown(() =>
			new PDFJPEGDecoder(buildSyntheticJPEGFrame(4700, 4700, 4, 0x44)).decode(),
		)
		expect(overCoeffLimit).toMatchObject({
			code: 'LIMIT',
			context: {
				width: 4700,
				height: 4700,
				bytes: 4700 * 4700 * 3,
				limit: PDF_DEFAULT_LIMIT_POLICY.stream.bytes,
			},
		})
	})
})

import type { PDFJPEGDecoderInterface } from '@src/core'
import { PDFJPEGDecoder } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildMinimalGrayJPEG, captureThrown } from '../../../setup.js'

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

	it('throws FORMAT when SOI marker or frame header is missing', () => {
		const badHeader = captureThrown(() => new PDFJPEGDecoder(Uint8Array.of(0, 1, 2, 3)).decode())
		expect(badHeader).toMatchObject({ code: 'FORMAT' })
		const emptyFrame = captureThrown(() =>
			new PDFJPEGDecoder(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)).decode(),
		)
		expect(emptyFrame).toMatchObject({ code: 'FORMAT' })
	})
})

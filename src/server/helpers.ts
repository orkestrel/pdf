import { inflateNativeRaw } from '@orkestrel/image/server'

/**
 * Inflates raw RFC 1951 deflate bytes under an uncompressed byte limit through Node native zlib.
 *
 * @param bytes - Raw compressed deflate payload without a zlib wrapper
 * @param limit - Maximum permitted decompressed byte count
 * @returns Newly allocated inflated byte array
 *
 * @example
 * ```ts
 * const raw = inflatePDFNative(Uint8Array.of(0x01, 0x02, 0x00, 0xfd, 0xff, 7, 9), 16)
 * raw // Uint8Array [7, 9]
 * ```
 */
export function inflatePDFNative(bytes: Uint8Array, limit: number): Uint8Array<ArrayBuffer> {
	return inflateNativeRaw(bytes, { limit })
}

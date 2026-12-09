# @orkestrel/pdf

> A bounded-memory PDF reader, rasterizer, and text extractor: random-access byte sources, a lazy random-access parser, strip-by-strip RGB24 rendering with a PNG encoder, reading-order text, and pooled worker jobs, in pure TypeScript for Node and the browser.

Open a PDF through a random-access byte source with the `createPDFDocument` function, resolve a
page with `document.page`, and rasterize it with `createPDFPageRenderer`. The renderer yields
opaque RGB24 strips of bounded height, so peak raster memory is one strip. Its `render` method
assembles the strips into one raster with a `png` encoder, and its `scan` method returns the
dominant image of a scanned page without re-encoding an eligible JPEG. `createPDFPageAnalyzer`
extracts a page's text in geometric reading order and profiles what the page draws, so
`inferPDFPageCategory` can tell a blank, scanned, digital, or mixed page apart. The document reads only the
bytes a request needs, over a byte array, an HTTP server that honours `Range` requests, a browser
`Blob`, or a local file. Every refusal is a `PDFError` with a machine-readable `code`, and every
safety cap is a limit the caller can tighten. A `PDFJob` names one operation as plain data, and
`createPDFWebWorker` and `createPDFNodeWorker` run jobs on pooled Web Workers or worker threads.
Source: [`src/core`](src/core), [`src/browser`](src/browser), and [`src/server`](src/server). Part
of the `@orkestrel` line.

## Install

```sh
npm install @orkestrel/pdf
```

## Requirements

The package runs under these conditions:

- Node.js ^22.18.0 || >= 24.4.0
- Runtime dependencies: `@orkestrel/codec`, `@orkestrel/contract`, `@orkestrel/image`, `@orkestrel/queue`, and `@orkestrel/worker`
- ESM and CommonJS builds ship for the core (`.`) and server (`./server`) entry points; an ESM build ships for the browser (`./browser`) entry point

## Usage

Open a document and render its first page as a PNG:

```ts
import { createPDFDocument, createPDFPageRenderer } from '@orkestrel/pdf'

const document = await createPDFDocument(bytes)
const page = await document.page(0)
const renderer = createPDFPageRenderer(page, { preset: 'balanced' })
const raster = await renderer.render()
const png = await raster.png() // a complete PNG byte buffer
```

The `preset` option sizes the raster on a vision token grid and takes `'sparse'`, `'balanced'`, or
`'dense'`; `width`, `height`, and `dpi` size it in pixels instead.

Extract a page's text in reading order and classify the page:

```ts
import {
	createPDFDocument,
	createPDFPageAnalyzer,
	inferPDFPageCategory,
	renderPDFText,
} from '@orkestrel/pdf'

const document = await createPDFDocument(bytes)
const analyzer = createPDFPageAnalyzer(await document.page(0))
const text = renderPDFText(await analyzer.text()) // blocks joined by blank lines
const category = inferPDFPageCategory(await analyzer.profile()) // 'blank', 'scanned', 'digital', or 'mixed'
```

Read a document from a browser `File` without loading it whole:

```ts
import { createPDFDocument } from '@orkestrel/pdf'
import { createPDFBlobSource } from '@orkestrel/pdf/browser'

const document = await createPDFDocument(createPDFBlobSource(file))
document.reads.fraction // the share of the file the reads fetched so far
```

Read a local file by position and release its descriptor:

```ts
import { createPDFDocument } from '@orkestrel/pdf'
import { createPDFFileSource } from '@orkestrel/pdf/server'

const source = await createPDFFileSource('document.pdf')
const document = await createPDFDocument(source)
const page = await document.page(0)
await source.destroy()
```

Render pages on a pool of worker threads. The thread script registers the job handler:

```ts
// pdf.worker.js
import { servePDFNodeWorker } from '@orkestrel/pdf/server'

servePDFNodeWorker()
```

Enqueue jobs against that worker module from the host process:

```ts
import { createPDFNodeWorker } from '@orkestrel/pdf/server'

const worker = createPDFNodeWorker({
	script: new URL('./pdf.worker.js', import.meta.url),
	concurrency: 4,
})
const outcome = await worker.enqueue({
	operation: 'png',
	source: { via: 'path', path: 'document.pdf' },
	index: 0,
})
if ('code' in outcome) console.log(outcome.code) // a refusal such as 'ENCRYPTED', never retried
await worker.destroy()
```

In the browser, `createPDFWebWorker` and `servePDFWebWorker` from `@orkestrel/pdf/browser` do the
same over module Web Workers, accept a `Blob` or `File` source, and transfer each reply's pixel and
PNG buffers back instead of copying them.

## Guide

For the full surface — the byte sources, `createPDFDocument` and the page handle, the strip-streaming
`PDFPageRenderer` with its `strips`, `render`, and `scan` methods, the `PDFPageAnalyzer` with its
`text` and `profile` methods, `computePDFGrid`, the worker jobs and their
support matrix, the `PDFError` refusals, and usage patterns — see [`guides/pdf.md`](guides/pdf.md).

## Package

Published with the entry points the `exports` field in `package.json` names:
the environment-agnostic core (`.`), the browser entry point (`./browser`), and the Node-only server
surface (`./server`).

## License

MIT © [Orkestrel](https://github.com/orkestrel) — see [LICENSE](./LICENSE).

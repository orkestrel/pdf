// A real module Web Worker entry the browser worker tests load by URL: it registers the PDF job
// handler on the worker's global scope, as a consumer's own `pdf.worker.js` does.
import { servePDFWebWorker } from '@src/browser'

servePDFWebWorker()

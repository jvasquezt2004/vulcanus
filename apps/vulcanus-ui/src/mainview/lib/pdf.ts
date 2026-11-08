import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

// The legacy build runs on older WebKit than the app's own target, which matters on Linux.
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDocument = pdfjs.PDFDocumentProxy;
export type PdfPage = pdfjs.PDFPageProxy;

export function openPdf(url: string) {
	const task = pdfjs.getDocument({ url });
	return { promise: task.promise, destroy: () => void task.destroy() };
}

/** Renders a page at `cssWidth` CSS pixels wide, crisp on high-density screens. */
export function renderPdfPage(page: PdfPage, canvas: HTMLCanvasElement, cssWidth: number) {
	const base = page.getViewport({ scale: 1 });
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const viewport = page.getViewport({ scale: (cssWidth / base.width) * dpr });
	canvas.width = Math.floor(viewport.width);
	canvas.height = Math.floor(viewport.height);
	canvas.style.width = `${cssWidth}px`;
	canvas.style.height = `${(cssWidth * base.height) / base.width}px`;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Canvas is unavailable");
	return page.render({ canvas, canvasContext: context, viewport });
}

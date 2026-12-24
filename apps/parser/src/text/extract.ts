/**
 * PDF → positioned text fragments.
 *
 * The parser works on FRAGMENTS with coordinates, not on reconstructed lines.
 * The fixtures show why: a Eucon order is a multi-column form, so two unrelated
 * values regularly share a row. Joining a row into one string glues them
 * together — `ONTEX Dourges` and the remark `ID = 878128594` become one line —
 * and any rule built on that string is guessing where one column ends.
 *
 * Keeping x and y lets a field ask the two questions that actually identify a
 * value in this document: "what is to the right of this label on the same row"
 * and "what is underneath this label in the same column".
 *
 * No OCR. If a page has no text layer this returns no fragments, and the caller
 * reports an unreadable PDF rather than reaching for image recognition.
 */

import { pathToFileURL } from "node:url";

/** One positioned run of text, exactly as the PDF's text layer stores it. */
export interface Fragment {
  readonly page: number;
  /** Distance from the left edge, in PDF points. */
  readonly x: number;
  /** Distance from the bottom edge, in PDF points: larger y is higher up. */
  readonly y: number;
  readonly text: string;
}

export interface ExtractedDocument {
  readonly pageCount: number;
  readonly fragments: readonly Fragment[];
}

/** Raised only for a PDF that cannot be opened at all. */
export class UnreadablePdfError extends Error {}

/**
 * Rows in these documents are not perfectly aligned: a label and its value can
 * sit a fraction of a point apart. Three points is wide enough to hold them
 * together and far below the ~12pt line spacing, so it never merges two rows.
 */
export const ROW_TOLERANCE = 3;

/** Columns are far apart in this form; 6 points absorbs sub-pixel drift only. */
export const COLUMN_TOLERANCE = 6;

export async function extractDocument(
  source: Uint8Array,
): Promise<ExtractedDocument> {
  const pdfjs = await loadPdfjs();

  let document;
  try {
    document = await pdfjs.getDocument({
      // A COPY, never the caller's array. pdfjs takes ownership of the buffer
      // it is given and detaches it, which would leave the caller holding an
      // unusable Uint8Array — and the Backend reads those same bytes AFTER
      // parsing, to write the PDF to storage. Reading a document must not
      // destroy it.
      data: new Uint8Array(source),
      // Everything below keeps extraction local, deterministic and text-only.
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      // Errors only. A damaged file is reported through the return value, so
      // pdfjs writing its own recovery notes to the console would be noise in
      // an import log the operator has to read.
      verbosity: 0,
    }).promise;
  } catch (error: unknown) {
    throw new UnreadablePdfError(
      error instanceof Error ? error.message : String(error),
    );
  }

  const fragments: Fragment[] = [];

  for (let page = 1; page <= document.numPages; page += 1) {
    const content = await (await document.getPage(page)).getTextContent();

    for (const item of content.items) {
      const run = item as { str?: unknown; transform?: unknown };

      if (typeof run.str !== "string" || run.str.trim() === "") {
        continue;
      }

      const transform = run.transform as number[] | undefined;

      if (!transform || transform.length < 6) {
        continue;
      }

      fragments.push({
        page,
        x: transform[4],
        y: transform[5],
        text: collapseWhitespace(run.str),
      });
    }
  }

  await document.destroy();

  return { pageCount: document.numPages, fragments: sortForReading(fragments) };
}

/**
 * Reading order: page, then top to bottom, then left to right.
 *
 * Sorting is total — page, y, x and finally the text itself — so two fragments
 * can never compare equal and the order cannot depend on the input sequence.
 * That is what makes parsing the same PDF twice produce identical output.
 */
function sortForReading(fragments: Fragment[]): Fragment[] {
  return [...fragments].sort(
    (left, right) =>
      left.page - right.page ||
      right.y - left.y ||
      left.x - right.x ||
      left.text.localeCompare(right.text),
  );
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** The build that runs under Node, without a browser worker. */
const PDFJS_SPECIFIER = "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * pdfjs, resolved from THIS package rather than from whoever called it.
 *
 * pdfjs-dist v4 ships as ES modules only, so it needs a real dynamic import;
 * `module: node16` in this package's tsconfig is what keeps TypeScript from
 * turning the one below into a `require`.
 *
 * ── NOT THROUGH `new Function` ──────────────────────────────────────────────
 * The import used to be hidden from the compilers in a `new Function`. V8 keeps
 * the compiled result of such a function and hands it out again with the link
 * to the script that FIRST created it. Under Jest that script belongs to a test
 * file that may be finished, so every later file in the same worker was refused
 * its import and read each PDF as unreadable. A literal import belongs to this
 * module and has no such history.
 *
 * `require.resolve` finds the copy declared in this package's dependencies,
 * whatever the package manager hoists. Converting it to a file URL is what lets
 * an absolute Windows path be imported at all. The bare specifier remains as a
 * fallback for a bundler that rewrites `require.resolve` away.
 */
async function loadPdfjs(): Promise<PdfjsModule> {
  let specifier = PDFJS_SPECIFIER;

  try {
    specifier = pathToFileURL(require.resolve(PDFJS_SPECIFIER)).href;
  } catch {
    // Falls through to the bare specifier below.
  }

  return (await import(specifier)) as PdfjsModule;
}

interface PdfjsModule {
  getDocument(parameters: {
    data: Uint8Array;
    useWorkerFetch: boolean;
    isEvalSupported: boolean;
    useSystemFonts: boolean;
    disableFontFace: boolean;
    verbosity: number;
  }): { promise: Promise<PdfDocument> };
}

interface PdfDocument {
  numPages: number;
  getPage(page: number): Promise<{
    getTextContent(): Promise<{ items: unknown[] }>;
  }>;
  destroy(): Promise<void>;
}

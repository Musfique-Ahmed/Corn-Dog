import fs from 'fs';
import path from 'path';

/**
 * F2-T7 — the uploaded file's type comes from the file.
 *
 * A uploader declares a content type. The declaration is a claim, not
 * a fact: it is whatever the client put in the multipart part's
 * headers, and the client is the party the server is defending
 * against. A file named `notes.txt` that is really an HTML document
 * would be stored, served back, and — with the wrong content type —
 * *rendered* by the browser as markup, in the application's origin.
 *
 * So the stored type is derived from the file's own bytes and its
 * extension, never from the declaration. The declaration is recorded
 * only so the operator can see that a file was mislabelled.
 *
 * **The sniff is a floor, not a proof.** A file whose leading bytes
 * match a known signature is that kind. A file whose bytes match
 * nothing known is judged by its extension, and only for the
 * extensions on the permitted list. A file whose bytes match a
 * *markup* signature is refused outright, whatever its extension: an
 * HTML or SVG file has no business being a study resource, and it is
 * the one shape an attacker can make the browser execute.
 */

/**
 * The kinds a resource may be stored as.
 *
 * These are the kinds the processing pipeline understands. A file that
 * is not one of them is refused.
 */
export type ResourceKind = 'pdf' | 'notes' | 'image' | 'textbook';

/**
 * The outcome of the sniff.
 */
export interface SniffedFile {
  /** The kind the file is stored as. */
  kind: ResourceKind;
  /** The content type stored with it and served under it. */
  mimeType: string;
  /** The extension the file was judged by, lowercased, with the dot. */
  extension: string;
}

/**
 * The error thrown when a file is outside the permitted kinds.
 */
export class UnsupportedFileTypeError extends Error {
  /** The extension that was judged, if any. */
  readonly extension: string;
  /** The reason, for the log. */
  readonly reason: string;

  constructor(originalName: string, extension: string, reason: string) {
    super(`the file "${originalName}" is not a supported kind (${reason})`);
    this.name = 'UnsupportedFileTypeError';
    this.extension = extension;
    this.reason = reason;
  }
}

/** The leading bytes that identify each binary kind. */
const SIGNATURES: Array<{
  /** The bytes the file must begin with. */
  magic: number[];
  /** The offset the magic is found at. */
  offset?: number;
  kind: ResourceKind;
  mimeType: string;
}> = [
  {
    // %PDF-
    magic: [0x25, 0x50, 0x44, 0x46, 0x2d],
    kind: 'pdf',
    mimeType: 'application/pdf',
  },
  {
    // PNG: \x89 P N G \r \n \x1a \n
    magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    kind: 'image',
    mimeType: 'image/png',
  },
  {
    // JPEG: FF D8 FF
    magic: [0xff, 0xd8, 0xff],
    kind: 'image',
    mimeType: 'image/jpeg',
  },
  {
    // GIF: "GIF8"
    magic: [0x47, 0x49, 0x46, 0x38],
    kind: 'image',
    mimeType: 'image/gif',
  },
  {
    // WebP: "RIFF" .... "WEBP"
    magic: [0x52, 0x49, 0x46, 0x46],
    offset: 8,
    kind: 'image',
    mimeType: 'image/webp',
  },
  {
    // BMP: "BM"
    magic: [0x42, 0x4d],
    kind: 'image',
    mimeType: 'image/bmp',
  },
];

/**
 * The extensions that are permitted, and what they become.
 *
 * An extension on this list is *necessary* but not *sufficient*: the
 * bytes must not contradict it, and a markup signature is refused
 * outright.
 */
const PERMITTED_EXTENSIONS: Record<string, { kind: ResourceKind; mimeType: string }> = {
  '.pdf': { kind: 'pdf', mimeType: 'application/pdf' },
  '.txt': { kind: 'notes', mimeType: 'text/plain; charset=utf-8' },
  '.md': { kind: 'notes', mimeType: 'text/markdown; charset=utf-8' },
  '.markdown': { kind: 'notes', mimeType: 'text/markdown; charset=utf-8' },
  '.docx': {
    kind: 'notes',
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  '.png': { kind: 'image', mimeType: 'image/png' },
  '.jpg': { kind: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.gif': { kind: 'image', mimeType: 'image/gif' },
  '.webp': { kind: 'image', mimeType: 'image/webp' },
  '.bmp': { kind: 'image', mimeType: 'image/bmp' },
};

/**
 * The extensions that are refused however they are named, because the
 * browser executes them.
 *
 * A `.html` file is a document the browser will run. A `.svg` is a
 * document the browser will run *and* fetch from the network while it
 * does. Neither is a study resource, and both are the shapes an
 * attacker uses to get their own code running in the application's
 * origin.
 */
const FORBIDDEN_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.shtml',
  '.svg',
  '.svgz',
  '.xml',
  '.xsl',
  '.xslt',
  '.mhtml',
  '.mht',
  '.hta',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.php',
  '.phtml',
  '.asp',
  '.aspx',
  '.jsp',
  '.cgi',
  '.pl',
  '.swf',
  '.jar',
  '.vbs',
]);

/**
 * The signatures that mean the file is a document the browser may
 * execute, whatever its extension says.
 *
 * A file whose bytes start with `<!DOCTYPE html` or `<svg` is markup
 * even if it is called `notes.txt`. The extension table is consulted
 * for the *kind*; this table is consulted for the *refusal*, and it
 * wins.
 */
const MARKUP_SIGNATURES: Array<{ magic: number[]; label: string }> = [
  { magic: [0x3c, 0x21, 0x44, 0x4f, 0x43, 0x54, 0x59, 0x50, 0x45], label: 'html' }, // <!DOCTYPE
  { magic: [0x3c, 0x68, 0x74, 0x6d, 0x6c], label: 'html' }, // <html
  { magic: [0x3c, 0x73, 0x76, 0x67], label: 'svg' }, // <svg
  { magic: [0x3c, 0x3f, 0x78, 0x6d, 0x6c], label: 'xml' }, // <?xml
  { magic: [0x3c, 0x25, 0x40], label: 'template' }, // <%@
  { magic: [0xef, 0xbb, 0xbf, 0x3c], label: 'markup' }, // BOM + <
];

/**
 * The DOCX signature.
 *
 * A `.docx` is a ZIP archive whose first entry is `[Content_Types].xml`.
 * The archive begins with `PK\x03\x04`, which is also the beginning of
 * every other ZIP file, so the bytes alone cannot distinguish a
 * document from an archive. The extension is the discriminator here.
 */
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

/**
 * Reads the leading bytes of a file.
 */
async function readHead(filePath: string, length: number): Promise<Buffer> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Whether the buffer begins with the given bytes, at the given offset.
 */
function startsWith(buffer: Buffer, magic: number[], offset = 0): boolean {
  if (buffer.length < offset + magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (buffer[offset + i] !== magic[i]) return false;
  }
  return true;
}

/**
 * The lowercased extension of a file name, with the dot.
 *
 * The name is reduced to its basename first: a name like
 * `../../etc/passwd` must be judged on `passwd`, not on a path.
 */
export function extensionOf(originalName: string): string {
  const base = path.basename(originalName || '');
  const ext = path.extname(base).toLowerCase();
  return ext;
}

/**
 * Derives a file's kind from its content and its extension.
 *
 * The order of the decisions:
 *
 *   1. A markup signature is refused, whatever the extension says.
 *   2. A binary signature that matches the extension's family is
 *      accepted under that family.
 *   3. A binary signature that *contradicts* the extension is refused:
 *      a `.txt` that is really a PDF is a file the uploader misnamed,
 *      and accepting it would store it under the wrong type.
 *   4. An extension on the permitted list is accepted.
 *   5. Anything else is refused.
 *
 * @throws UnsupportedFileTypeError when the file is outside the
 *   permitted kinds.
 */
export async function sniffFileType(
  filePath: string,
  originalName: string
): Promise<SniffedFile> {
  const extension = extensionOf(originalName);
  const head = await readHead(filePath, 16);

  // 1. Markup is refused outright.
  for (const sig of MARKUP_SIGNATURES) {
    if (startsWith(head, sig.magic)) {
      throw new UnsupportedFileTypeError(
        originalName,
        extension,
        `the content is ${sig.label}, which the browser may execute`
      );
    }
  }

  // 2 and 3. A binary signature decides, and it must agree with the
  // extension's family.
  for (const sig of SIGNATURES) {
    if (!startsWith(head, sig.magic, sig.offset ?? 0)) continue;

    const declared = PERMITTED_EXTENSIONS[extension];
    if (declared && declared.kind === sig.kind) {
      return { kind: sig.kind, mimeType: sig.mimeType, extension };
    }
    // The signature and the extension disagree. The file is refused
    // rather than stored under a type that does not describe it.
    throw new UnsupportedFileTypeError(
      originalName,
      extension,
      `the content is ${sig.mimeType} but the name says ${extension || 'nothing'}`
    );
  }

  // A ZIP archive: permitted only as a `.docx`, and only because the
  // pipeline can read one.
  if (startsWith(head, ZIP_MAGIC)) {
    if (extension === '.docx') {
      return {
        kind: 'notes',
        mimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        extension,
      };
    }
    throw new UnsupportedFileTypeError(
      originalName,
      extension,
      'the content is a zip archive, which is not a permitted kind'
    );
  }

  // 4 and 5. Judged by the extension.
  if (FORBIDDEN_EXTENSIONS.has(extension)) {
    throw new UnsupportedFileTypeError(
      originalName,
      extension,
      'the extension is one the browser may execute'
    );
  }

  const permitted = PERMITTED_EXTENSIONS[extension];
  if (!permitted) {
    throw new UnsupportedFileTypeError(
      originalName,
      extension,
      extension ? 'the extension is not permitted' : 'the file has no extension'
    );
  }

  return {
    kind: permitted.kind,
    mimeType: permitted.mimeType,
    extension,
  };
}

/**
 * The content type a stored file is served under.
 *
 * The stored type is used. The declaration the uploader sent is never
 * used: it is a claim about a file, and the file is what matters.
 *
 * Every file is served as an **attachment** with `nosniff`, so the
 * browser downloads it rather than rendering it. A stored study
 * resource is not a document the application needs the browser to
 * interpret, and an attachment cannot be turned into markup by a
 * crafted name.
 */
export function servedContentType(mimeType: string): string {
  // A text type is served as plain text rather than as markup. The
  // `charset` is kept so a non-ASCII document reads correctly.
  if (mimeType.startsWith('text/')) {
    return mimeType.includes('charset') ? mimeType : `${mimeType}; charset=utf-8`;
  }
  return mimeType;
}

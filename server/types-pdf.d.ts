declare module 'pdf-parse' {
  export interface PdfResult {
    numpages: number;
    info: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    text: string;
    version?: string;
  }
  export interface PdfOptions {}
  export function pdf(buffer: Buffer, options?: PdfOptions): Promise<PdfResult>;
  const _default: (buffer: Buffer, options?: PdfOptions) => Promise<PdfResult>;
  export default _default;
}

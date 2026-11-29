declare module 'html2pdf.js' {
  interface Html2PdfOptions {
    margin?: number | number[];
    filename?: string;
    image?: { type?: string; quality?: number };
    html2canvas?: Record<string, unknown>;
    jsPDF?: { unit?: string; format?: string; orientation?: string };
    pagebreak?: Record<string, unknown>;
  }

  interface Html2PdfDocument {
    getNumberOfPages(): number;
    setPage(page: number): Html2PdfDocument;
    setDrawColor(red: number, green: number, blue: number): Html2PdfDocument;
    setLineWidth(width: number): Html2PdfDocument;
    line(x1: number, y1: number, x2: number, y2: number): Html2PdfDocument;
    setFont(font: string, style?: string): Html2PdfDocument;
    setFontSize(size: number): Html2PdfDocument;
    setTextColor(red: number, green: number, blue: number): Html2PdfDocument;
    text(text: string, x: number, y: number, options?: { align?: 'left' | 'center' | 'right' }): Html2PdfDocument;
    internal: {
      pageSize: {
        getWidth(): number;
        getHeight(): number;
      };
    };
  }

  interface Html2Pdf {
    set(options: Html2PdfOptions): Html2Pdf;
    from(element: HTMLElement): Html2Pdf;
    save(): Promise<void>;
    output(type: string): Promise<unknown>;
    get(key: 'pdf'): Promise<Html2PdfDocument>;
    toPdf(): Html2Pdf;
    toImg(): Html2Pdf;
    toCanvas(): Html2Pdf;
    toContainer(): Html2Pdf;
  }

  function html2pdf(): Html2Pdf;
  export = html2pdf;
}

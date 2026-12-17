export type FieldType = 'text' | 'number' | 'password' | 'select' | 'color';
export interface Field {
  name: string;
  label: string;
  type: FieldType;
  default?: string;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
}
export interface Tool {
  id: string;
  name: string;
  category: Category;
  blurb: string;
  endpoint: string;
  accept: string;
  multiple?: boolean;
  minFiles?: number;
  maxFiles?: number;
  secondFile?: { name: string; label: string; accept: string };
  fields?: Field[];
  resultKind: 'download' | 'json';
  note?: string;
  popular?: boolean;
}
export type Category =
  | 'Organize PDF'
  | 'Optimize PDF'
  | 'Convert PDF'
  | 'Edit PDF'
  | 'PDF Security'
  | 'More Tools';

export const CATEGORIES: Category[] = [
  'Organize PDF', 'Optimize PDF', 'Convert PDF', 'Edit PDF', 'PDF Security', 'More Tools',
];

const PDF = '.pdf,application/pdf';
const IMG = '.jpg,.jpeg,.png,image/jpeg,image/png';
const pw: Field = { name: 'password', label: 'PDF password (only if protected)', type: 'password' };
const pagesField = (label = 'Pages', placeholder = 'e.g. 1,3-5'): Field => ({
  name: 'pages', label, type: 'text', placeholder,
  help: 'Use commas and ranges, e.g. 1,3-5. Leave as "all" where allowed.',
});

export const TOOLS: Tool[] = [
  // Organize
  { id: 'merge', name: 'Merge PDF', category: 'Organize PDF', popular: true, blurb: 'Combine several PDFs into one — drag files into your order, 1 merges first.', endpoint: '/api/tools/merge', accept: PDF, multiple: true, minFiles: 2, fields: [pw], resultKind: 'download' },
  { id: 'split', name: 'Split PDF', category: 'Organize PDF', popular: true, blurb: 'Split into one PDF per page, or by page ranges (ZIP).', endpoint: '/api/tools/split', accept: PDF, fields: [{ name: 'ranges', label: 'Ranges (optional)', type: 'text', placeholder: 'e.g. 1-2,3-5 — empty = every page separately' }, pw], resultKind: 'download' },
  { id: 'organize', name: 'Organize PDF', category: 'Organize PDF', blurb: 'Reorder pages — or drop pages by leaving them out.', endpoint: '/api/tools/organize', accept: PDF, fields: [{ name: 'order', label: 'New page order', type: 'text', placeholder: 'e.g. 3,1,2' }, pw], resultKind: 'download' },
  { id: 'remove-pages', name: 'Remove Pages', category: 'Organize PDF', blurb: 'Delete the pages you select.', endpoint: '/api/tools/remove-pages', accept: PDF, fields: [pagesField('Pages to remove'), pw], resultKind: 'download' },
  { id: 'extract-pages', name: 'Extract Pages', category: 'Organize PDF', blurb: 'Create a new PDF from selected pages.', endpoint: '/api/tools/extract-pages', accept: PDF, fields: [pagesField('Pages to extract'), pw], resultKind: 'download' },
  { id: 'rotate', name: 'Rotate PDF', category: 'Organize PDF', blurb: 'Rotate all pages or just the ones you choose.', endpoint: '/api/tools/rotate', accept: PDF, fields: [{ name: 'angle', label: 'Angle', type: 'select', default: '90', options: [{ value: '90', label: '90° clockwise' }, { value: '180', label: '180°' }, { value: '270', label: '270° clockwise' }] }, { ...pagesField('Pages'), default: 'all' }, pw], resultKind: 'download' },
  { id: 'page-numbers', name: 'Add Page Numbers', category: 'Organize PDF', blurb: 'Number pages with your position and format.', endpoint: '/api/tools/page-numbers', accept: PDF, fields: [{ name: 'position', label: 'Position', type: 'select', default: 'bottom-center', options: ['bottom-center', 'bottom-left', 'bottom-right', 'top-center', 'top-left', 'top-right'].map((v) => ({ value: v, label: v.replace('-', ' · ') })) }, { name: 'format', label: 'Format', type: 'text', default: '{n}', help: '{n} = page number, {total} = total pages. E.g. Page {n} of {total}' }, { name: 'start', label: 'Start at', type: 'number', default: '1' }, pw], resultKind: 'download' },

  // Optimize
  { id: 'compress', name: 'Compress PDF', category: 'Optimize PDF', popular: true, blurb: 'Shrink PDFs at three levels. Batch supported; real before/after sizes shown.', endpoint: '/api/tools/compress', accept: PDF, multiple: true, fields: [{ name: 'level', label: 'Compression level', type: 'select', default: 'recommended', options: [{ value: 'low', label: 'Low — lossless tidy, best quality' }, { value: 'recommended', label: 'Recommended — balanced' }, { value: 'extreme', label: 'Extreme — smallest file' }] }, pw], resultKind: 'download', note: 'Estimates are never promised — you see the actual result size after processing.' },
  { id: 'repair', name: 'Repair PDF', category: 'Optimize PDF', blurb: 'Rebuild a damaged PDF structure so it opens cleanly.', endpoint: '/api/tools/repair', accept: PDF, fields: [pw], resultKind: 'download' },

  // Convert
  { id: 'jpg-to-pdf', name: 'JPG to PDF', category: 'Convert PDF', popular: true, blurb: 'Turn JPG images into a PDF — drag to set page order.', endpoint: '/api/tools/image-to-pdf', accept: '.jpg,.jpeg,image/jpeg', multiple: true, fields: [{ name: 'page_size', label: 'Page size', type: 'select', default: 'fit', options: [{ value: 'fit', label: 'Fit image' }, { value: 'a4', label: 'A4 with margins' }] }], resultKind: 'download' },
  { id: 'png-to-pdf', name: 'PNG to PDF', category: 'Convert PDF', blurb: 'Turn PNG images into a PDF — drag to set page order.', endpoint: '/api/tools/image-to-pdf', accept: '.png,image/png', multiple: true, fields: [{ name: 'page_size', label: 'Page size', type: 'select', default: 'fit', options: [{ value: 'fit', label: 'Fit image' }, { value: 'a4', label: 'A4 with margins' }] }], resultKind: 'download' },
  { id: 'pdf-to-jpg', name: 'PDF to JPG', category: 'Convert PDF', popular: true, blurb: 'Render pages as JPG images (ZIP).', endpoint: '/api/tools/pdf-to-images', accept: PDF, fields: [{ name: 'format', label: 'Format', type: 'select', default: 'jpg', options: [{ value: 'jpg', label: 'JPG' }] }, { name: 'dpi', label: 'Resolution (DPI)', type: 'number', default: '150' }, { ...pagesField('Pages'), default: 'all' }, pw], resultKind: 'download' },
  { id: 'pdf-to-png', name: 'PDF to PNG', category: 'Convert PDF', blurb: 'Render pages as crisp PNG images (ZIP).', endpoint: '/api/tools/pdf-to-images', accept: PDF, fields: [{ name: 'format', label: 'Format', type: 'select', default: 'png', options: [{ value: 'png', label: 'PNG' }] }, { name: 'dpi', label: 'Resolution (DPI)', type: 'number', default: '150' }, { ...pagesField('Pages'), default: 'all' }, pw], resultKind: 'download' },
  { id: 'word-to-pdf', name: 'Word to PDF', category: 'Convert PDF', blurb: 'Convert .docx/.doc to PDF via LibreOffice.', endpoint: '/api/tools/office-to-pdf', accept: '.docx,.doc', resultKind: 'download', note: 'Requires LibreOffice on the server (included in the Docker image). If unavailable, you will see a clear message — never a fake result.' },
  { id: 'excel-to-pdf', name: 'Excel to PDF', category: 'Convert PDF', blurb: 'Convert .xlsx/.xls to PDF via LibreOffice.', endpoint: '/api/tools/office-to-pdf', accept: '.xlsx,.xls', resultKind: 'download', note: 'Requires LibreOffice on the server (included in the Docker image).' },
  { id: 'powerpoint-to-pdf', name: 'PowerPoint to PDF', category: 'Convert PDF', blurb: 'Convert .pptx/.ppt to PDF via LibreOffice.', endpoint: '/api/tools/office-to-pdf', accept: '.pptx,.ppt', resultKind: 'download', note: 'Requires LibreOffice on the server (included in the Docker image).' },
  { id: 'pdf-to-word', name: 'PDF to Word', category: 'Convert PDF', blurb: 'Extract text into an editable .docx.', endpoint: '/api/tools/pdf-to-office', accept: PDF, fields: [{ name: 'format', label: 'Format', type: 'select', default: 'docx', options: [{ value: 'docx', label: 'Word (.docx)' }] }, pw], resultKind: 'download', note: 'Text-based extraction: words and page breaks are preserved; exact layout and styling are not.' },
  { id: 'pdf-to-excel', name: 'PDF to Excel', category: 'Convert PDF', blurb: 'Extract text lines into an .xlsx sheet.', endpoint: '/api/tools/pdf-to-office', accept: PDF, fields: [{ name: 'format', label: 'Format', type: 'select', default: 'xlsx', options: [{ value: 'xlsx', label: 'Excel (.xlsx)' }] }, pw], resultKind: 'download', note: 'Text-based extraction: simple column splitting only; complex tables will need cleanup.' },
  { id: 'pdf-to-powerpoint', name: 'PDF to PowerPoint', category: 'Convert PDF', blurb: 'One slide per page with extracted text.', endpoint: '/api/tools/pdf-to-office', accept: PDF, fields: [{ name: 'format', label: 'Format', type: 'select', default: 'pptx', options: [{ value: 'pptx', label: 'PowerPoint (.pptx)' }] }, pw], resultKind: 'download', note: 'Text-based extraction: one text slide per page; original design is not reproduced.' },

  // Edit
  { id: 'add-text', name: 'Add Text', category: 'Edit PDF', blurb: 'Place text on a page at an exact position.', endpoint: '/api/tools/add-text', accept: PDF, fields: [{ name: 'text', label: 'Text', type: 'text', placeholder: 'Type your text' }, { name: 'page', label: 'Page', type: 'number', default: '1' }, { name: 'x', label: 'X (points from left)', type: 'number', default: '72' }, { name: 'y', label: 'Y (points from top)', type: 'number', default: '72' }, { name: 'font_size', label: 'Font size', type: 'number', default: '14' }, { name: 'color', label: 'Colour', type: 'color', default: '#111827' }, pw], resultKind: 'download' },
  { id: 'add-image', name: 'Add Image / Signature', category: 'Edit PDF', blurb: 'Stamp an image or signature onto a page.', endpoint: '/api/tools/add-image', accept: PDF, secondFile: { name: 'image', label: 'Image or signature (JPG/PNG)', accept: IMG }, fields: [{ name: 'page', label: 'Page', type: 'number', default: '1' }, { name: 'x', label: 'X (points from left)', type: 'number', default: '72' }, { name: 'y', label: 'Y (points from top)', type: 'number', default: '72' }, { name: 'width', label: 'Width (points)', type: 'number', default: '200' }, pw], resultKind: 'download' },
  { id: 'highlight', name: 'Highlight Text', category: 'Edit PDF', blurb: 'Highlight every occurrence of a word or phrase.', endpoint: '/api/tools/highlight', accept: PDF, fields: [{ name: 'term', label: 'Word or phrase', type: 'text' }, pw], resultKind: 'download' },
  { id: 'watermark', name: 'Add Watermark', category: 'Edit PDF', popular: true, blurb: 'A diagonal watermark across every page.', endpoint: '/api/tools/watermark', accept: PDF, fields: [{ name: 'text', label: 'Watermark text', type: 'text', placeholder: 'CONFIDENTIAL' }, { name: 'opacity', label: 'Opacity (0–1)', type: 'number', default: '0.18' }, { name: 'font_size', label: 'Font size', type: 'number', default: '48' }, { name: 'angle', label: 'Angle (degrees)', type: 'number', default: '45' }, { name: 'color', label: 'Colour', type: 'color', default: '#666677' }, pw], resultKind: 'download' },
  { id: 'background', name: 'Page Background', category: 'Edit PDF', blurb: 'Add a solid background colour behind every page.', endpoint: '/api/tools/background', accept: PDF, fields: [{ name: 'color', label: 'Background colour', type: 'color', default: '#f5f1e8' }, pw], resultKind: 'download' },
  { id: 'crop', name: 'Crop PDF', category: 'Edit PDF', blurb: 'Trim margins from pages (points; 72 = 1 inch).', endpoint: '/api/tools/crop', accept: PDF, fields: [{ name: 'left', label: 'Trim left', type: 'number', default: '0' }, { name: 'top', label: 'Trim top', type: 'number', default: '0' }, { name: 'right', label: 'Trim right', type: 'number', default: '0' }, { name: 'bottom', label: 'Trim bottom', type: 'number', default: '0' }, { ...pagesField('Pages'), default: 'all' }, pw], resultKind: 'download' },

  // Security
  { id: 'protect', name: 'Protect PDF', category: 'PDF Security', popular: true, blurb: 'Encrypt with AES-256 and a password.', endpoint: '/api/tools/protect', accept: PDF, fields: [{ name: 'password', label: 'New password', type: 'password' }], resultKind: 'download' },
  { id: 'unlock', name: 'Unlock PDF', category: 'PDF Security', blurb: 'Remove password protection you own.', endpoint: '/api/tools/unlock', accept: PDF, fields: [{ name: 'password', label: 'Current password', type: 'password' }], resultKind: 'download', note: 'Only unlock documents you have permission to access.' },
  { id: 'redact', name: 'Redact PDF', category: 'PDF Security', blurb: 'Permanently remove sensitive words — not just cover them.', endpoint: '/api/tools/redact', accept: PDF, fields: [{ name: 'terms', label: 'Terms to redact (comma-separated)', type: 'text', placeholder: 'e.g. salary, account number' }, pw], resultKind: 'download' },
  { id: 'validate', name: 'Check PDF Security', category: 'PDF Security', blurb: 'Inspect encryption, permissions and structure.', endpoint: '/api/tools/validate', accept: PDF, fields: [pw], resultKind: 'json' },

  // More
  { id: 'ocr', name: 'OCR PDF', category: 'More Tools', blurb: 'Make scanned PDFs searchable with OCRmyPDF/Tesseract.', endpoint: '/api/tools/ocr', accept: PDF, fields: [{ name: 'language', label: 'Language code', type: 'text', default: 'eng', help: 'e.g. eng, hin, eng+hin' }], resultKind: 'download', note: 'Requires OCRmyPDF + Tesseract on the server. If unavailable, you will see a clear message — never a fake result.' },
  { id: 'compare', name: 'Compare PDFs', category: 'More Tools', blurb: 'See what text changed between two PDFs.', endpoint: '/api/tools/compare', accept: PDF, multiple: true, minFiles: 2, maxFiles: 2, resultKind: 'json' },
  { id: 'metadata', name: 'PDF Metadata', category: 'More Tools', blurb: 'View or edit title, author, subject and keywords.', endpoint: '/api/tools/metadata', accept: PDF, fields: [{ name: 'action', label: 'Action', type: 'select', default: 'view', options: [{ value: 'view', label: 'View metadata' }, { value: 'edit', label: 'Edit metadata' }] }, { name: 'title', label: 'Title (edit mode)', type: 'text' }, { name: 'author', label: 'Author (edit mode)', type: 'text' }, { name: 'subject', label: 'Subject (edit mode)', type: 'text' }, { name: 'keywords', label: 'Keywords (edit mode)', type: 'text' }, pw], resultKind: 'download', note: 'In view mode the metadata is shown on screen instead of a download.' },
  { id: 'info', name: 'PDF Information', category: 'More Tools', blurb: 'Pages, size, dimensions and document details.', endpoint: '/api/tools/info', accept: PDF, fields: [pw], resultKind: 'json' },
];

export const toolById = (id: string) => TOOLS.find((t) => t.id === id);

import {
  ATTACHMENT_ROLE_LABELS,
  ContextualAmount,
  ContextualDate,
  ContextualReference,
  DocumentEvidenceRef,
  DocumentPageContent,
  DocumentProcessingStatus,
  DocumentRecord,
  EmailAttachmentRecord,
  EmailMetadata,
  ExtractedDocumentFields,
  ExtractionMethod,
  ExtractionQuality
} from './documentTypes';
import {
  extractDocumentInformation,
  GeminiDocumentExtractionPayload,
  mergeGeminiBackupExtraction
} from './documentExtractor';
import {
  isLowQualityOcrText,
  OcrProviderFn,
  runLocalOcr
} from './documentOcrService';
import {
  createFileFromAttachmentBytes,
  detectAttachmentRole,
  parseDocxArrayBuffer,
  parseEmlBuffer,
  parseMsgBuffer,
  RawExtractedAttachment
} from './documentEmailService';
import { buildIntegratedEmailDescription } from './structuredDescriptionBuilder';

export const SUPPORTED_DOCUMENT_EXTENSIONS = [
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.docx',
  '.eml',
  '.msg'
] as const;

export const MAX_DOCUMENT_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB safety limit per file

export interface ParsedRawDocument {
  fileType: 'pdf' | 'image' | 'docx' | 'email';
  pageCount: number;
  pages: DocumentPageContent[];
  failedPages?: number[];
  rawText: string;
  extractionMethod: ExtractionMethod;
  ocrAverageConfidence?: number;
  hasLowQualityOcr: boolean;
}

export interface ProcessDocumentOptions {
  /** Optional custom OCR implementation (useful in automated tests) */
  ocrProvider?: OcrProviderFn;
  /** Optional custom PDF buffer parser (useful in automated Node tests) */
  pdfParser?: (bytes: Uint8Array, fileName: string) => Promise<ParsedRawDocument>;
  /** Allow calling server-side Gemini extraction backup ONLY when rules need assistance */
  enableGeminiBackup?: boolean;
  /** Optional custom fetch implementation for testing */
  fetchFn?: typeof fetch;
  /** Progress callback per file */
  onStage?: (stage: string) => void;
}

let pdfjsLibPromise: Promise<any> | null = null;

export async function loadPdfJs(): Promise<any> {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = (async () => {
      const pdfjs = await import('pdfjs-dist');
      const workerUrlMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      if (pdfjs.GlobalWorkerOptions) {
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrlMod.default;
      }
      return pdfjs;
    })().catch(err => {
      pdfjsLibPromise = null;
      throw err;
    });
  }
  return pdfjsLibPromise;
}

export function isSupportedDocumentFile(file: { name: string; type?: string }): boolean {
  const lower = (file.name || '').toLowerCase();
  const hasExt = SUPPORTED_DOCUMENT_EXTENSIONS.some(ext => lower.endsWith(ext));
  if (hasExt) return true;
  const mime = (file.type || '').toLowerCase();
  return (
    mime === 'application/pdf' ||
    mime === 'image/jpeg' ||
    mime === 'image/png' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'message/rfc822' ||
    mime === 'application/vnd.ms-outlook'
  );
}

export function detectDocumentFileType(file: { name: string; type?: string }): 'pdf' | 'image' | 'docx' | 'email' {
  const lower = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();
  if (lower.endsWith('.eml') || lower.endsWith('.msg') || mime === 'message/rfc822' || mime === 'application/vnd.ms-outlook') {
    return 'email';
  }
  if (lower.endsWith('.docx') || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return 'docx';
  }
  if (lower.endsWith('.pdf') || mime === 'application/pdf') {
    return 'pdf';
  }
  return 'image';
}

function getDefaultExtractionMethod(fileName: string, fileType: 'pdf' | 'image' | 'docx' | 'email'): ExtractionMethod {
  if (fileType === 'email') {
    return fileName.toLowerCase().endsWith('.msg') ? 'CORREO_MSG' : 'CORREO_EML';
  }
  if (fileType === 'docx') return 'DOCX_TEXTO';
  if (fileType === 'pdf') return 'PDF_TEXTO_DIGITAL';
  return 'OCR_IMAGEN';
}

/**
 * Generates unique internal IDs and disambiguated display names when duplicate filenames are uploaded.
 */
export function createQueuedDocumentRecords(
  files: File[],
  existingDocs: DocumentRecord[] = []
): DocumentRecord[] {
  const nameCounts = new Map<string, number>();
  for (const existing of existingDocs) {
    const key = existing.fileName.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }

  const now = new Date().toISOString();
  const queued: DocumentRecord[] = [];

  for (const file of files) {
    if (!isSupportedDocumentFile(file)) continue;

    const key = file.name.toLowerCase();
    const prevCount = nameCounts.get(key) || 0;
    const nextCount = prevCount + 1;
    nameCounts.set(key, nextCount);

    const uniqueId = `doc-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const displayFileName = nextCount > 1 ? `${file.name} (#${nextCount})` : file.name;
    const fileType = detectDocumentFileType(file);
    const previewUrl =
      fileType === 'image' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function' &&
      typeof Blob !== 'undefined' &&
      file instanceof Blob
        ? URL.createObjectURL(file)
        : undefined;

    queued.push({
      id: uniqueId,
      fileName: file.name,
      displayFileName,
      fileType,
      mimeType: file.type || (fileType === 'pdf' ? 'application/pdf' : fileType === 'email' ? 'message/rfc822' : 'application/octet-stream'),
      fileSize: file.size,
      originalFile: file,
      previewUrl,
      pageCount: 0,
      pages: [],
      rawText: '',
      extractionMethod: getDefaultExtractionMethod(file.name, fileType),
      extractionQuality: 'MEDIA',
      fields: {
        numeroExpediente: '',
        expedienteFuente: 'NO_IDENTIFICADO',
        tipoDocumental: fileType === 'email' ? 'Correo electrónico PQRS' : 'No identificado',
        hechos: '',
        peticion: '',
        pretensiones: '',
        producto: 'No especificado expresamente',
        fechas: [],
        valores: [],
        tarjetaUltimos4: [],
        cus: [],
        referencias: [],
        entidadRelacionada: [],
        seccionesDetectadas: []
      },
      structuredDescription: '',
      evidences: [],
      alerts: [],
      status: 'PENDIENTE',
      geminiTrace: { used: false },
      manualCorrections: [],
      createdAt: now,
      updatedAt: now
    });
  }

  return queued;
}

/**
 * Reconstructs ordered lines from PDF.js text items preserving vertical & horizontal reading order.
 */
function reconstructPdfPageLines(items: any[]): string {
  const positioned = items
    .filter(item => item && typeof item.str === 'string' && item.str.trim().length > 0)
    .map(item => ({
      str: item.str,
      x: Array.isArray(item.transform) ? Number(item.transform[4]) || 0 : 0,
      y: Array.isArray(item.transform) ? Number(item.transform[5]) || 0 : 0,
      hasEOL: Boolean(item.hasEOL)
    }));

  if (positioned.length === 0) return '';

  positioned.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 4) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: string[] = [];
  let currentLine: string[] = [];
  let lastY: number | null = null;

  for (const item of positioned) {
    if (lastY !== null && Math.abs(item.y - lastY) > 6) {
      if (currentLine.length > 0) {
        lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
        currentLine = [];
      }
    }
    currentLine.push(item.str);
    lastY = item.y;
    if (item.hasEOL) {
      lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
      currentLine = [];
      lastY = null;
    }
  }

  if (currentLine.length > 0) {
    lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
  }

  return lines.filter(Boolean).join('\n');
}

function yieldToBrowser(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Extracts ALL pages from a PDF byte buffer using PDF.js, automatically applying local OCR
 * on scanned pages. Individual page errors are recorded in `failedPages` without aborting remaining pages.
 */
export async function parsePdfBuffer(
  bytes: Uint8Array,
  ocrProvider: OcrProviderFn,
  onStage?: (stage: string) => void
): Promise<ParsedRawDocument> {
  const pdfjs = await loadPdfJs();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const loadingTask = pdfjs.getDocument({ data: copy });
  const pdf = await loadingTask.promise;

  const pageCount: number = pdf.numPages || 0;
  const pages: DocumentPageContent[] = [];
  const failedPages: number[] = [];
  let digitalPagesCount = 0;
  let ocrPagesCount = 0;
  const ocrConfidences: number[] = [];
  let hasLowQualityOcr = false;

  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    try {
      onStage?.(`Leyendo página ${pageNum} de ${pageCount}...`);
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const digitalText = reconstructPdfPageLines(textContent.items || []);

      const hasMeaningfulDigitalText =
        digitalText.replace(/\s+/g, '').length >= 35 &&
        /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{3,}/.test(digitalText);

      if (hasMeaningfulDigitalText) {
        digitalPagesCount++;
        pages.push({
          pageNumber: pageNum,
          text: digitalText,
          method: 'PDF_TEXT'
        });
      } else {
        onStage?.(`Aplicando OCR en página ${pageNum} de ${pageCount}...`);
        const viewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error(`No fue posible preparar el lienzo de OCR para la página ${pageNum}.`);
        }
        await page.render({ canvasContext: ctx, viewport }).promise;
        const ocrRes = await ocrProvider(canvas);
        canvas.width = 0;
        canvas.height = 0;

        ocrPagesCount++;
        ocrConfidences.push(ocrRes.confidence);
        if (ocrRes.lowQuality) hasLowQualityOcr = true;

        pages.push({
          pageNumber: pageNum,
          text: ocrRes.text || digitalText,
          method: 'OCR',
          ocrConfidence: ocrRes.confidence,
          hasLowQualityOcr: ocrRes.lowQuality
        });
      }
    } catch (pageErr: any) {
      failedPages.push(pageNum);
      pages.push({
        pageNumber: pageNum,
        text: '',
        method: 'PDF_TEXT',
        pageError: pageErr?.message || `No fue posible leer la página ${pageNum}.`
      });
    }

    await yieldToBrowser();
  }

  let extractionMethod: ExtractionMethod = 'PDF_TEXTO_DIGITAL';
  if (ocrPagesCount > 0 && digitalPagesCount > 0) {
    extractionMethod = 'HIBRIDO_PDF_OCR';
  } else if (ocrPagesCount > 0) {
    extractionMethod = 'OCR_PDF_ESCANEADO';
  }

  const ocrAverageConfidence =
    ocrConfidences.length > 0
      ? Math.round(ocrConfidences.reduce((sum, v) => sum + v, 0) / ocrConfidences.length)
      : undefined;

  const rawText = pages
    .map(p => (p.pageError ? `[Página ${p.pageNumber} - Error: ${p.pageError}]` : `[Página ${p.pageNumber}]\n${p.text}`))
    .join('\n\n')
    .trim();

  return {
    fileType: 'pdf',
    pageCount,
    pages,
    failedPages,
    rawText,
    extractionMethod,
    ocrAverageConfidence,
    hasLowQualityOcr
  };
}

async function parsePdfFile(
  file: File,
  ocrProvider: OcrProviderFn,
  onStage?: (stage: string) => void
): Promise<ParsedRawDocument> {
  const buffer = await file.arrayBuffer();
  return parsePdfBuffer(new Uint8Array(buffer), ocrProvider, onStage);
}

/**
 * Extracts text from a JPG/JPEG/PNG image Blob/File via local OCR.
 */
async function parseImageBlob(
  blob: Blob,
  ocrProvider: OcrProviderFn,
  onStage?: (stage: string) => void
): Promise<ParsedRawDocument> {
  onStage?.('Ejecutando OCR sobre la imagen...');
  const ocrRes = await ocrProvider(blob);
  const lowQuality = ocrRes.lowQuality || isLowQualityOcrText(ocrRes.text, ocrRes.confidence);

  const page: DocumentPageContent = {
    pageNumber: 1,
    text: ocrRes.text,
    method: 'OCR',
    ocrConfidence: ocrRes.confidence,
    hasLowQualityOcr: lowQuality
  };

  return {
    fileType: 'image',
    pageCount: 1,
    pages: [page],
    failedPages: [],
    rawText: `[Imagen - Página 1]\n${ocrRes.text}`.trim(),
    extractionMethod: 'OCR_IMAGEN',
    ocrAverageConfidence: ocrRes.confidence,
    hasLowQualityOcr: lowQuality
  };
}

/**
 * Extracts text from a standalone or attached .docx file.
 */
async function parseDocxBytes(
  bytes: Uint8Array,
  onStage?: (stage: string) => void
): Promise<ParsedRawDocument> {
  onStage?.('Leyendo contenido de documento DOCX...');
  const pages = await parseDocxArrayBuffer(bytes);
  const rawText = pages
    .map(p => `[Página ${p.pageNumber}]\n${p.text}`)
    .join('\n\n')
    .trim();
  return {
    fileType: 'docx',
    pageCount: pages.length,
    pages,
    failedPages: [],
    rawText,
    extractionMethod: 'DOCX_TEXTO',
    hasLowQualityOcr: false
  };
}

/**
 * Pure pipeline helper that turns already-parsed pages into a fully evaluated DocumentRecord
 * (including optional controlled Gemini extraction backup). Used both in browser & Node tests.
 */
export async function evaluateParsedDocument(
  baseDoc: DocumentRecord,
  parsed: ParsedRawDocument,
  options: ProcessDocumentOptions = {}
): Promise<DocumentRecord> {
  const fetchImpl = options.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
  const allowGeminiBackup = options.enableGeminiBackup ?? true;

  let evaluation = extractDocumentInformation(parsed.pages, baseDoc.fileName, {
    ocrAverageConfidence: parsed.ocrAverageConfidence,
    hasLowQualityOcr: parsed.hasLowQualityOcr
  });

  if (parsed.failedPages && parsed.failedPages.length > 0) {
    evaluation.alerts.push(
      `No se pudieron leer las páginas: ${parsed.failedPages.join(', ')}.`
    );
    if (evaluation.status === 'PROCESADO_CORRECTAMENTE') {
      evaluation.status = 'REVISION_INDIVIDUAL';
      evaluation.extractionQuality = 'MEDIA';
    }
  }

  let geminiTrace: DocumentRecord['geminiTrace'] = { used: false };

  // Section 8: Controlled Gemini backup ONLY when rules need structural assistance
  if (allowGeminiBackup && evaluation.needsGeminiBackup && fetchImpl) {
    const reason = evaluation.geminiBackupReason || 'Estructura compleja o sin encabezados claros.';
    try {
      options.onStage?.('Aplicando respaldo controlado de extracción documental...');
      const res = await fetchImpl('/api/extract-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: baseDoc.fileName,
          text: parsed.rawText.slice(0, 60000),
          reason
        })
      });

      const contentType = res.headers?.get?.('content-type') || '';
      if (res.ok && contentType.toLowerCase().includes('application/json')) {
        const data = await res.json();
        if (data?.success && data.extracted) {
          evaluation = mergeGeminiBackupExtraction(
            evaluation,
            data.extracted as GeminiDocumentExtractionPayload,
            baseDoc.fileName,
            {
              ocrAverageConfidence: parsed.ocrAverageConfidence,
              hasLowQualityOcr: parsed.hasLowQualityOcr
            }
          );
          geminiTrace = {
            used: true,
            reason,
            timestamp: new Date().toISOString()
          };
        } else {
          geminiTrace = {
            used: false,
            reason,
            error: data?.error || 'Respuesta incompleta en respaldo de extracción.'
          };
        }
      } else {
        geminiTrace = {
          used: false,
          reason,
          error: `Respaldo no disponible (HTTP ${res.status}). Se conservó extracción por reglas.`
        };
      }
    } catch (err: any) {
      geminiTrace = {
        used: false,
        reason,
        error: err?.message || 'Error al consultar respaldo de extracción. Se conservó extracción por reglas.'
      };
    }
  }

  const taggedEvidences = evaluation.evidences.map(ev => ({
    ...ev,
    sourceFile: ev.sourceFile || baseDoc.fileName
  }));

  return {
    ...baseDoc,
    fileType: parsed.fileType,
    pageCount: parsed.pageCount,
    pages: parsed.pages,
    rawText: parsed.rawText,
    extractionMethod: parsed.extractionMethod,
    ocrAverageConfidence: parsed.ocrAverageConfidence,
    extractionQuality: evaluation.extractionQuality,
    fields: evaluation.fields,
    structuredDescription: evaluation.structuredDescription,
    evidences: taggedEvidences,
    alerts: evaluation.alerts,
    status: evaluation.status,
    errorMessage: undefined,
    geminiTrace,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Processes a single raw email attachment (PDF, image, DOCX, or unsupported) without ever throwing.
 */
async function processRawAttachment(
  raw: RawExtractedAttachment,
  index: number,
  options: ProcessDocumentOptions
): Promise<EmailAttachmentRecord> {
  const id = `att-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
  const { file, previewUrl } = createFileFromAttachmentBytes(raw.content, raw.fileName, raw.mimeType);

  if (raw.fileType === 'unsupported') {
    return {
      id,
      fileName: raw.fileName,
      format: raw.format,
      mimeType: raw.mimeType,
      size: raw.size,
      fileType: 'unsupported',
      status: 'NO_COMPATIBLE',
      readSummary: `Formato ${raw.format} no compatible para lectura automática; requiere revisión manual.`,
      role: 'NO_COMPATIBLE',
      pageCount: 0,
      pages: [],
      failedPages: [],
      rawText: '',
      evidences: [],
      alerts: [`Adjunto "${raw.fileName}" en formato ${raw.format} no compatible; requiere revisión.`],
      originalFile: file,
      previewUrl
    };
  }

  if (!raw.content || raw.content.byteLength === 0) {
    return {
      id,
      fileName: raw.fileName,
      format: raw.format,
      mimeType: raw.mimeType,
      size: 0,
      fileType: raw.fileType,
      status: 'ERROR_DE_LECTURA',
      readSummary: 'Archivo adjunto vacío o dañado.',
      role: 'DOCUMENTO_COMPLEMENTARIO',
      extractionMethod: 'FALLIDO',
      pageCount: 0,
      pages: [],
      failedPages: [],
      rawText: '',
      evidences: [],
      alerts: [`No se pudo leer el adjunto "${raw.fileName}" porque está vacío o dañado.`],
      errorMessage: 'Archivo adjunto vacío o dañado.',
      originalFile: file,
      previewUrl
    };
  }

  try {
    const ocrProvider = options.ocrProvider ?? runLocalOcr;
    let parsed: ParsedRawDocument;

    if (raw.fileType === 'pdf') {
      if (options.pdfParser) {
        parsed = await options.pdfParser(raw.content, raw.fileName);
      } else {
        parsed = await parsePdfBuffer(raw.content, ocrProvider, (st) =>
          options.onStage?.(`Adjunto ${raw.fileName}: ${st}`)
        );
      }
    } else if (raw.fileType === 'docx') {
      parsed = await parseDocxBytes(raw.content, (st) =>
        options.onStage?.(`Adjunto ${raw.fileName}: ${st}`)
      );
    } else {
      const copy = new Uint8Array(raw.content.byteLength);
      copy.set(raw.content);
      const blob = new Blob([copy], { type: raw.mimeType || 'image/png' });
      parsed = await parseImageBlob(blob, ocrProvider, (st) =>
        options.onStage?.(`Adjunto ${raw.fileName}: ${st}`)
      );
    }

    const evalRes = extractDocumentInformation(parsed.pages, raw.fileName, {
      ocrAverageConfidence: parsed.ocrAverageConfidence,
      hasLowQualityOcr: parsed.hasLowQualityOcr
    });

    const effectiveRawText =
      (parsed.rawText || '').trim().length > 0
        ? parsed.rawText
        : parsed.pages
            .map(p =>
              p.pageError
                ? `[Página ${p.pageNumber} - Error: ${p.pageError}]`
                : `[Página ${p.pageNumber}]\n${p.text}`
            )
            .join('\n\n')
            .trim();

    const role = detectAttachmentRole(effectiveRawText, raw.fileName);
    const failedPages = parsed.failedPages || [];
    const alerts: string[] = [];

    if (failedPages.length > 0) {
      alerts.push(`En "${raw.fileName}" no se pudieron leer las páginas: ${failedPages.join(', ')}.`);
    }
    if (parsed.hasLowQualityOcr) {
      alerts.push(
        `Calidad de OCR baja en adjunto "${raw.fileName}"${
          typeof parsed.ocrAverageConfidence === 'number' ? ` (${parsed.ocrAverageConfidence}%)` : ''
        }.`
      );
    }

    const taggedEvidences: DocumentEvidenceRef[] = evalRes.evidences.map(ev => ({
      ...ev,
      sourceFile: raw.fileName
    }));

    // Always preserve at least 1 evidence trace if attachment had readable text without headings
    if (taggedEvidences.length === 0 && parsed.pages.some(p => p.text.trim().length > 10)) {
      const firstReadable = parsed.pages.find(p => p.text.trim().length > 10)!;
      taggedEvidences.push({
        field: ATTACHMENT_ROLE_LABELS[role],
        page: firstReadable.pageNumber,
        section: 'CONTENIDO ADJUNTO',
        excerpt: firstReadable.text.replace(/\s+/g, ' ').trim().slice(0, 140),
        sourceFile: raw.fileName
      });
    }

    let status: EmailAttachmentRecord['status'] = 'PROCESADO_CORRECTAMENTE';
    if (parsed.hasLowQualityOcr) {
      status = 'OCR_BAJA_CALIDAD';
    } else if (failedPages.length > 0 || effectiveRawText.trim().length < 15) {
      status = 'PROCESADO_CON_ALERTAS';
    }

    const methodDesc =
      parsed.extractionMethod === 'PDF_TEXTO_DIGITAL'
        ? `PDF texto (${parsed.pageCount} pág.)`
        : parsed.extractionMethod === 'OCR_PDF_ESCANEADO'
        ? `OCR PDF (${parsed.pageCount} pág., ${parsed.ocrAverageConfidence ?? 0}%)`
        : parsed.extractionMethod === 'HIBRIDO_PDF_OCR'
        ? `PDF + OCR (${parsed.pageCount} pág.)`
        : parsed.extractionMethod === 'DOCX_TEXTO'
        ? `DOCX (${parsed.pageCount} pág.)`
        : `OCR imagen (${parsed.ocrAverageConfidence ?? 0}%)`;

    const readSummary = `${methodDesc} · ${ATTACHMENT_ROLE_LABELS[role]}${
      failedPages.length > 0 ? ` · Error en pág. ${failedPages.join(', ')}` : ''
    }`;

    return {
      id,
      fileName: raw.fileName,
      format: raw.format,
      mimeType: raw.mimeType,
      size: raw.size,
      fileType: raw.fileType,
      status,
      readSummary,
      role,
      extractionMethod: parsed.extractionMethod,
      pageCount: parsed.pageCount,
      pages: parsed.pages,
      failedPages,
      rawText: effectiveRawText,
      ocrAverageConfidence: parsed.ocrAverageConfidence,
      detectedExpediente:
        evalRes.fields.expedienteFuente === 'DOCUMENTO'
          ? evalRes.fields.numeroExpediente
          : undefined,
      extractedFields: {
        ...evalRes.fields,
        fechas: evalRes.fields.fechas.map(d => ({ ...d, sourceFile: raw.fileName })),
        valores: evalRes.fields.valores.map(v => ({ ...v, sourceFile: raw.fileName })),
        cus: evalRes.fields.cus.map(c => ({ ...c, sourceFile: raw.fileName })),
        referencias: evalRes.fields.referencias.map(r => ({ ...r, sourceFile: raw.fileName }))
      },
      evidences: taggedEvidences,
      alerts,
      originalFile: file,
      previewUrl
    };
  } catch (err: any) {
    const errMsg = err?.message || 'Error inesperado al leer el adjunto.';
    return {
      id,
      fileName: raw.fileName,
      format: raw.format,
      mimeType: raw.mimeType,
      size: raw.size,
      fileType: raw.fileType,
      status: 'ERROR_DE_LECTURA',
      readSummary: `Error de lectura: ${errMsg}`,
      role: 'DOCUMENTO_COMPLEMENTARIO',
      extractionMethod: 'FALLIDO',
      pageCount: 0,
      pages: [],
      failedPages: [],
      rawText: '',
      evidences: [],
      alerts: [`Error leyendo adjunto "${raw.fileName}": ${errMsg}`],
      errorMessage: errMsg,
      originalFile: file,
      previewUrl
    };
  }
}

function normalizeExpedienteKey(exp: string): string {
  return exp.trim().toUpperCase().replace(/[\s_]+/g, '-');
}

function dedupeDates(list: ContextualDate[]): ContextualDate[] {
  const seen = new Set<string>();
  const out: ContextualDate[] = [];
  for (const item of list) {
    const key = item.value.toLowerCase().trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function dedupeAmounts(list: ContextualAmount[]): ContextualAmount[] {
  const seen = new Set<string>();
  const out: ContextualAmount[] = [];
  for (const item of list) {
    const key = item.value.replace(/[\s$COP]/gi, '').trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function dedupeRefs(list: ContextualReference[]): ContextualReference[] {
  const seen = new Set<string>();
  const out: ContextualReference[] = [];
  for (const item of list) {
    const key = item.value.toUpperCase().trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Pure integrator combining an email's metadata/body with its already-processed attachments.
 * Enforces all Section 4 & Section 5 rules:
 * - Detects conflicting expediente numbers across email and attachments; excludes conflicting attachments from merge and flags for individual review.
 * - Never mistakes a receipt/support or previous bank response for a new client petition.
 * - Deduplicates dates, amounts, CUS, references, cards and entities across email + compatible attachments.
 * - Preserves full source-file + page traceability.
 */
export async function evaluateParsedEmailWithAttachments(
  baseDoc: DocumentRecord,
  emailMetadata: EmailMetadata,
  attachments: EmailAttachmentRecord[],
  options: ProcessDocumentOptions = {}
): Promise<DocumentRecord> {
  const emailCompositeText = [
    `Asunto: ${emailMetadata.subject}`,
    `Remitente: ${emailMetadata.sender}`,
    `Fecha: ${emailMetadata.date}`,
    '',
    emailMetadata.bodyText
  ]
    .join('\n')
    .trim();

  const emailPages: DocumentPageContent[] = [
    {
      pageNumber: 1,
      text: emailCompositeText,
      method: 'EMAIL_TEXT'
    }
  ];

  const emailEval = extractDocumentInformation(emailPages, baseDoc.fileName);
  const emailSourceLabel = `${baseDoc.fileName} (Correo)`;

  const emailEvidences: DocumentEvidenceRef[] = emailEval.evidences.map(ev => ({
    ...ev,
    sourceFile: emailSourceLabel
  }));
  if (emailEvidences.length === 0 && emailMetadata.bodyText.trim()) {
    emailEvidences.push({
      field: 'Mensaje del correo',
      page: 1,
      section: 'CUERPO DEL CORREO',
      excerpt: emailMetadata.bodyText.replace(/\s+/g, ' ').trim().slice(0, 140),
      sourceFile: emailSourceLabel
    });
  }

  // 1. Detect distinct expediente numbers across email & attachments (Section 5 conflict guard)
  const detectedExpedientesList: Array<{ expediente: string; sourceFile: string }> = [];
  const normalizedExpSet = new Set<string>();

  let primaryExpediente =
    emailEval.fields.expedienteFuente === 'DOCUMENTO'
      ? emailEval.fields.numeroExpediente
      : '';
  let primaryExpedienteSource = emailEval.fields.expedienteFuente;

  if (primaryExpediente) {
    detectedExpedientesList.push({ expediente: primaryExpediente, sourceFile: emailSourceLabel });
    normalizedExpSet.add(normalizeExpedienteKey(primaryExpediente));
  }

  for (const att of attachments) {
    if (att.detectedExpediente && att.role !== 'RESPUESTA_ANTERIOR_BANCO') {
      const norm = normalizeExpedienteKey(att.detectedExpediente);
      detectedExpedientesList.push({ expediente: att.detectedExpediente, sourceFile: att.fileName });
      if (!primaryExpediente) {
        primaryExpediente = att.detectedExpediente;
        primaryExpedienteSource = 'DOCUMENTO';
      }
      normalizedExpSet.add(norm);
    }
  }

  const hasConflictingExpedientes = normalizedExpSet.size > 1;
  const primaryExpNorm = primaryExpediente ? normalizeExpedienteKey(primaryExpediente) : '';

  const evaluatedAttachments: EmailAttachmentRecord[] = attachments.map(att => {
    if (
      hasConflictingExpedientes &&
      att.detectedExpediente &&
      att.role !== 'RESPUESTA_ANTERIOR_BANCO' &&
      normalizeExpedienteKey(att.detectedExpediente) !== primaryExpNorm
    ) {
      return {
        ...att,
        excludedDueToConflict: true,
        alerts: [
          ...att.alerts,
          `Número de expediente distinto (${att.detectedExpediente}) frente al expediente principal (${primaryExpediente}). No se mezcló su contenido.`
        ]
      };
    }
    return att;
  });

  // Fallback to filename expediente only if neither email nor compatible attachments had one
  if (!primaryExpediente && emailEval.fields.expedienteFuente === 'NOMBRE_ARCHIVO') {
    primaryExpediente = emailEval.fields.numeroExpediente;
    primaryExpedienteSource = 'NOMBRE_ARCHIVO';
  }

  // 2. Merge compatible, non-conflicting attachments following Section 5 rules
  const integrableAttachments = evaluatedAttachments.filter(
    att =>
      !att.excludedDueToConflict &&
      att.status !== 'NO_COMPATIBLE' &&
      att.status !== 'ERROR_DE_LECTURA' &&
      Boolean(att.extractedFields)
  );

  // Hechos: email facts + additional non-duplicate facts from client filings / complementary docs
  let mergedHechos = emailEval.fields.hechos.trim() || emailMetadata.bodyText.trim();
  let mergedPeticion = emailEval.fields.peticion.trim();
  let mergedPretensiones = emailEval.fields.pretensiones.trim();
  let mergedProducto = emailEval.fields.producto;
  let mergedTipoDoc =
    emailEval.fields.tipoDocumental !== 'No identificado'
      ? emailEval.fields.tipoDocumental
      : `Correo electrónico (${emailMetadata.format})`;

  const allDates: ContextualDate[] = emailEval.fields.fechas.map(d => ({ ...d, sourceFile: emailSourceLabel }));
  const allAmounts: ContextualAmount[] = emailEval.fields.valores.map(v => ({ ...v, sourceFile: emailSourceLabel }));
  const allCus: ContextualReference[] = emailEval.fields.cus.map(c => ({ ...c, sourceFile: emailSourceLabel }));
  const allRefs: ContextualReference[] = emailEval.fields.referencias.map(r => ({ ...r, sourceFile: emailSourceLabel }));
  const allCardLast4 = new Set<string>(emailEval.fields.tarjetaUltimos4);
  const allEntities = new Set<string>(emailEval.fields.entidadRelacionada);
  const allSections = new Set<string>(emailEval.fields.seccionesDetectadas);
  const allEvidences: DocumentEvidenceRef[] = [...emailEvidences];

  const emailMentionsAttachedFiling = /\badjunt(?:o|amos|a)|anex(?:o|amos)|en\s+el\s+(?:pdf|documento|archivo)\s+adjunto\b/i.test(
    `${emailMetadata.subject} ${emailMetadata.bodyText}`
  );

  for (const att of integrableAttachments) {
    const af = att.extractedFields!;
    allEvidences.push(...att.evidences);

    // Promote express banking product if email didn't specify it
    if (
      mergedProducto === 'No especificado expresamente' &&
      af.producto &&
      af.producto !== 'No especificado expresamente'
    ) {
      mergedProducto = af.producto;
    }

    // Only client filings (or complementary docs when email explicitly refers to attached request) can supply/complement PETICIÓN
    // NEVER take a petition from SOPORTE_COMPROBANTE or RESPUESTA_ANTERIOR_BANCO!
    const canSupplyPetition =
      att.role === 'ESCRITO_CLIENTE' ||
      (att.role === 'DOCUMENTO_COMPLEMENTARIO' && !mergedPeticion && emailMentionsAttachedFiling);

    if (canSupplyPetition) {
      if (af.tipoDocumental && af.tipoDocumental !== 'No identificado' && mergedTipoDoc.startsWith('Correo electrónico')) {
        mergedTipoDoc = `Correo con ${af.tipoDocumental}`;
      }
      if (!mergedPeticion && af.peticion.trim()) {
        mergedPeticion = af.peticion.trim();
      } else if (
        att.role === 'ESCRITO_CLIENTE' &&
        af.peticion.trim() &&
        !mergedPeticion.toLowerCase().includes(af.peticion.trim().slice(0, 40).toLowerCase())
      ) {
        mergedPeticion = `${mergedPeticion}\n${af.peticion.trim()}`.trim();
      }

      if (!mergedPretensiones && af.pretensiones.trim()) {
        mergedPretensiones = af.pretensiones.trim();
      }
    }

    // Add factual details from non-bank-response attachments when email body is brief
    if (att.role !== 'RESPUESTA_ANTERIOR_BANCO' && af.hechos.trim()) {
      if (!mergedHechos || mergedHechos.length < 40) {
        mergedHechos = af.hechos.trim();
      }
    }

    // Collect supporting dates, amounts, CUS, references, last4, entities (never from previous bank response as primary petition anchors)
    if (att.role !== 'RESPUESTA_ANTERIOR_BANCO') {
      allDates.push(...af.fechas);
      allAmounts.push(...af.valores);
      allCus.push(...af.cus);
      allRefs.push(...af.referencias);
      af.tarjetaUltimos4.forEach(d => allCardLast4.add(d));
    }
    af.entidadRelacionada.forEach(e => allEntities.add(e));
    af.seccionesDetectadas.forEach(s => allSections.add(s));
  }

  const mergedFields: ExtractedDocumentFields = {
    numeroExpediente: primaryExpediente,
    expedienteFuente: primaryExpedienteSource,
    tipoDocumental: mergedTipoDoc,
    hechos: mergedHechos,
    peticion: mergedPeticion,
    pretensiones: mergedPretensiones,
    producto: mergedProducto,
    fechas: dedupeDates(allDates),
    valores: dedupeAmounts(allAmounts),
    tarjetaUltimos4: Array.from(allCardLast4),
    cus: dedupeRefs(allCus),
    referencias: dedupeRefs(allRefs),
    entidadRelacionada: Array.from(allEntities),
    seccionesDetectadas: Array.from(allSections)
  };

  // 3. Build integrated structured description (A. Correo, B. Adjuntos, C. Relación/Evidencias)
  let structuredDescription = buildIntegratedEmailDescription(
    emailMetadata,
    emailEval.fields,
    mergedFields,
    evaluatedAttachments,
    allEvidences
  );

  // 4. Alerts, quality & status evaluation
  const alerts: string[] = [];
  if (hasConflictingExpedientes) {
    const summary = detectedExpedientesList
      .map(item => `${item.expediente} (${item.sourceFile})`)
      .join(', ');
    alerts.push(
      `Se detectaron expedientes diferentes entre el correo y sus adjuntos: ${summary}. No se mezclaron sus contenidos; requiere revisión individual.`
    );
  }

  if (primaryExpedienteSource === 'NOMBRE_ARCHIVO') {
    alerts.push(`Número de expediente (${primaryExpediente}) obtenido del nombre del archivo; confirmar frente al contenido.`);
  } else if (primaryExpedienteSource === 'NO_IDENTIFICADO') {
    alerts.push('No se encontró número de expediente ni en el correo ni en los adjuntos.');
  }

  let hasLowQualityOcr = false;
  let hasAttachmentError = false;
  let hasUnsupportedAttachment = false;
  const ocrScores: number[] = [];

  for (const att of evaluatedAttachments) {
    if (typeof att.ocrAverageConfidence === 'number') {
      ocrScores.push(att.ocrAverageConfidence);
    }
    if (att.status === 'OCR_BAJA_CALIDAD') hasLowQualityOcr = true;
    if (att.status === 'ERROR_DE_LECTURA' || att.failedPages.length > 0) hasAttachmentError = true;
    if (att.status === 'NO_COMPATIBLE') hasUnsupportedAttachment = true;
    for (const al of att.alerts) {
      if (!alerts.includes(al)) alerts.push(al);
    }
  }

  const missingHechos = mergedFields.hechos.trim().length < 20;
  const missingPeticion = mergedFields.peticion.trim().length < 15 && mergedFields.pretensiones.trim().length < 15;
  if (missingHechos) alerts.push('No se identificaron hechos suficientemente claros entre el correo y los adjuntos.');
  if (missingPeticion) alerts.push('No se identificó con claridad la petición expresa del cliente.');

  // Optional controlled Gemini backup ONLY if email+attachments still lack clear hechos/peticion
  let geminiTrace: DocumentRecord['geminiTrace'] = { used: false };
  const fetchImpl = options.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
  const allowGeminiBackup = options.enableGeminiBackup ?? true;

  const combinedRawText = [
    `=== CORREO (${emailMetadata.format}): ${baseDoc.fileName} ===`,
    emailCompositeText,
    ...evaluatedAttachments
      .filter(a => !a.excludedDueToConflict && a.rawText.trim())
      .map(a => `\n=== ADJUNTO: ${a.fileName} (${ATTACHMENT_ROLE_LABELS[a.role]}) ===\n${a.rawText}`)
  ]
    .join('\n\n')
    .trim();

  if (
    allowGeminiBackup &&
    fetchImpl &&
    !hasConflictingExpedientes &&
    !hasLowQualityOcr &&
    (missingHechos || missingPeticion) &&
    combinedRawText.length >= 60
  ) {
    const reason = 'Correo/adjuntos sin estructura fija suficiente para separar hechos y peticiones.';
    try {
      options.onStage?.('Aplicando respaldo controlado de extracción para correo y adjuntos...');
      const res = await fetchImpl('/api/extract-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: baseDoc.fileName,
          text: combinedRawText.slice(0, 60000),
          reason
        })
      });
      const contentType = res.headers?.get?.('content-type') || '';
      if (res.ok && contentType.toLowerCase().includes('application/json')) {
        const data = await res.json();
        if (data?.success && data.extracted) {
          const ai = data.extracted as GeminiDocumentExtractionPayload;
          if (ai.hechos && ai.hechos.trim().length > mergedFields.hechos.length) {
            mergedFields.hechos = ai.hechos.trim();
          }
          if (ai.peticion && ai.peticion.trim().length > mergedFields.peticion.length) {
            mergedFields.peticion = ai.peticion.trim();
          }
          if (ai.pretensiones && ai.pretensiones.trim().length > mergedFields.pretensiones.length) {
            mergedFields.pretensiones = ai.pretensiones.trim();
          }
          if (
            ai.producto &&
            !/^no\s+especificado/i.test(ai.producto.trim()) &&
            mergedFields.producto === 'No especificado expresamente'
          ) {
            mergedFields.producto = ai.producto.trim();
          }
          structuredDescription = buildIntegratedEmailDescription(
            emailMetadata,
            emailEval.fields,
            mergedFields,
            evaluatedAttachments,
            allEvidences
          );
          geminiTrace = {
            used: true,
            reason,
            timestamp: new Date().toISOString()
          };
        }
      }
    } catch (err: any) {
      geminiTrace = {
        used: false,
        reason,
        error: err?.message || 'Error en respaldo de extracción.'
      };
    }
  }

  let extractionQuality: ExtractionQuality = 'ALTA';
  let status: DocumentProcessingStatus = 'PROCESADO_CORRECTAMENTE';

  if (hasLowQualityOcr) {
    extractionQuality = 'BAJA';
    status = 'OCR_BAJA_CALIDAD';
  } else if (hasConflictingExpedientes) {
    extractionQuality = 'MEDIA';
    status = 'REVISION_INDIVIDUAL';
  } else if (mergedFields.hechos.trim().length < 20 && mergedFields.peticion.trim().length < 15) {
    extractionQuality = 'BAJA';
    status = 'INFORMACION_INCOMPLETA';
  } else if (mergedFields.hechos.trim().length < 20 || (mergedFields.peticion.trim().length < 15 && mergedFields.pretensiones.trim().length < 15)) {
    extractionQuality = 'MEDIA';
    status = 'INFORMACION_INCOMPLETA';
  } else if (hasAttachmentError || hasUnsupportedAttachment || alerts.length > 0) {
    extractionQuality = 'MEDIA';
    status = 'REVISION_INDIVIDUAL';
  }

  const totalPages =
    1 + evaluatedAttachments.reduce((acc, att) => acc + (att.pageCount || 0), 0);

  const ocrAverageConfidence =
    ocrScores.length > 0
      ? Math.round(ocrScores.reduce((s, n) => s + n, 0) / ocrScores.length)
      : undefined;

  const extractionMethod: ExtractionMethod =
    evaluatedAttachments.length > 0
      ? 'CORREO_CON_ADJUNTOS'
      : emailMetadata.format === 'MSG'
      ? 'CORREO_MSG'
      : 'CORREO_EML';

  return {
    ...baseDoc,
    fileType: 'email',
    pageCount: totalPages,
    pages: emailPages,
    rawText: combinedRawText,
    extractionMethod,
    ocrAverageConfidence,
    extractionQuality,
    fields: mergedFields,
    structuredDescription,
    evidences: allEvidences,
    alerts,
    status,
    errorMessage: undefined,
    geminiTrace,
    emailMetadata,
    attachments: evaluatedAttachments,
    hasConflictingExpedientes,
    detectedExpedientesList,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Parses an .eml or .msg file from raw bytes, automatically processes every attachment,
 * and returns the integrated DocumentRecord.
 */
export async function processEmailBytes(
  baseDoc: DocumentRecord,
  bytes: Uint8Array,
  format: 'EML' | 'MSG',
  options: ProcessDocumentOptions = {}
): Promise<DocumentRecord> {
  options.onStage?.(`Leyendo correo electrónico (${format}) y extrayendo adjuntos...`);
  const envelope =
    format === 'MSG'
      ? await parseMsgBuffer(bytes)
      : await parseEmlBuffer(bytes);

  const processedAttachments: EmailAttachmentRecord[] = [];
  for (let i = 0; i < envelope.attachments.length; i++) {
    const rawAtt = envelope.attachments[i];
    options.onStage?.(
      `Procesando adjunto ${i + 1} de ${envelope.attachments.length}: ${rawAtt.fileName}`
    );
    const processedAtt = await processRawAttachment(rawAtt, i, options);
    processedAttachments.push(processedAtt);
    await yieldToBrowser();
  }

  return evaluateParsedEmailWithAttachments(
    baseDoc,
    envelope.metadata,
    processedAttachments,
    options
  );
}

/**
 * Reads a browser File (PDF, JPG, JPEG, PNG, DOCX, EML, MSG), extracts text/OCR/attachments,
 * structures fields, and returns the updated DocumentRecord without throwing across batch boundaries.
 */
export async function processSingleDocumentFile(
  doc: DocumentRecord,
  options: ProcessDocumentOptions = {}
): Promise<DocumentRecord> {
  try {
    const file = doc.originalFile;
    if (!file) {
      throw new Error('Archivo original no disponible para lectura.');
    }
    if (!isSupportedDocumentFile(file)) {
      throw new Error('Formato no admitido. Solo se permiten PDF, JPG, JPEG, PNG, DOCX, EML o MSG.');
    }
    if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
      throw new Error('El archivo supera el tamaño máximo permitido (25 MB).');
    }

    if (doc.fileType === 'email') {
      const format: 'EML' | 'MSG' = doc.fileName.toLowerCase().endsWith('.msg') ? 'MSG' : 'EML';
      const buffer = await file.arrayBuffer();
      return await processEmailBytes(doc, new Uint8Array(buffer), format, options);
    }

    const ocrProvider = options.ocrProvider ?? runLocalOcr;
    let parsed: ParsedRawDocument;

    if (doc.fileType === 'pdf') {
      parsed = await parsePdfFile(file, ocrProvider, options.onStage);
    } else if (doc.fileType === 'docx') {
      const buffer = await file.arrayBuffer();
      parsed = await parseDocxBytes(new Uint8Array(buffer), options.onStage);
    } else {
      parsed = await parseImageBlob(file, ocrProvider, options.onStage);
    }

    return await evaluateParsedDocument(doc, parsed, options);
  } catch (err: any) {
    const message = err?.message || 'Error inesperado al leer el documento.';
    return {
      ...doc,
      extractionMethod: 'FALLIDO',
      extractionQuality: 'BAJA',
      status: 'ERROR_DE_LECTURA',
      errorMessage: message,
      alerts: [message],
      updatedAt: new Date().toISOString()
    };
  }
}

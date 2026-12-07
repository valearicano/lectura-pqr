import {
  DocumentPageContent,
  DocumentRecord,
  ExtractionMethod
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

export const SUPPORTED_DOCUMENT_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'] as const;
export const MAX_DOCUMENT_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB safety limit per file

export interface ParsedRawDocument {
  fileType: 'pdf' | 'image';
  pageCount: number;
  pages: DocumentPageContent[];
  rawText: string;
  extractionMethod: ExtractionMethod;
  ocrAverageConfidence?: number;
  hasLowQualityOcr: boolean;
}

export interface ProcessDocumentOptions {
  /** Optional custom OCR implementation (useful in automated tests) */
  ocrProvider?: OcrProviderFn;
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
  return mime === 'application/pdf' || mime === 'image/jpeg' || mime === 'image/png';
}

export function detectDocumentFileType(file: { name: string; type?: string }): 'pdf' | 'image' {
  const lower = (file.name || '').toLowerCase();
  if (lower.endsWith('.pdf') || (file.type || '').toLowerCase() === 'application/pdf') {
    return 'pdf';
  }
  return 'image';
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
      mimeType: file.type || (fileType === 'pdf' ? 'application/pdf' : 'image/png'),
      fileSize: file.size,
      originalFile: file,
      previewUrl,
      pageCount: 0,
      pages: [],
      rawText: '',
      extractionMethod: fileType === 'pdf' ? 'PDF_TEXTO_DIGITAL' : 'OCR_IMAGEN',
      extractionQuality: 'MEDIA',
      fields: {
        numeroExpediente: '',
        expedienteFuente: 'NO_IDENTIFICADO',
        tipoDocumental: 'No identificado',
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

  // Sort top-to-bottom (higher Y first in PDF coordinate space), then left-to-right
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
 * Extracts text from a PDF file using PDF.js, automatically applying local OCR
 * on scanned pages that contain insufficient digital text.
 */
async function parsePdfFile(
  file: File,
  ocrProvider: OcrProviderFn,
  onStage?: (stage: string) => void
): Promise<ParsedRawDocument> {
  const pdfjs = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;

  const pageCount: number = pdf.numPages || 0;
  const pages: DocumentPageContent[] = [];
  let digitalPagesCount = 0;
  let ocrPagesCount = 0;
  const ocrConfidences: number[] = [];
  let hasLowQualityOcr = false;

  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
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
      // Scanned page -> render to canvas and run local OCR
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
      // Clean up canvas memory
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
    .map(p => `[Página ${p.pageNumber}]\n${p.text}`)
    .join('\n\n')
    .trim();

  return {
    fileType: 'pdf',
    pageCount,
    pages,
    rawText,
    extractionMethod,
    ocrAverageConfidence,
    hasLowQualityOcr
  };
}

/**
 * Extracts text from a JPG/JPEG/PNG image via local OCR.
 */
async function parseImageFile(
  file: File,
  ocrProvider: OcrProviderFn,
  onStage?: (stage: string) => void
): Promise<ParsedRawDocument> {
  onStage?.('Ejecutando OCR sobre la imagen...');
  const ocrRes = await ocrProvider(file);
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
    rawText: `[Imagen - Página 1]\n${ocrRes.text}`.trim(),
    extractionMethod: 'OCR_IMAGEN',
    ocrAverageConfidence: ocrRes.confidence,
    hasLowQualityOcr: lowQuality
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
    evidences: evaluation.evidences,
    alerts: evaluation.alerts,
    status: evaluation.status,
    errorMessage: undefined,
    geminiTrace,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Reads a browser File (PDF, JPG, JPEG, PNG), extracts text/OCR, structures fields,
 * and returns the updated DocumentRecord without ever throwing across batch boundaries.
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
      throw new Error('Formato no admitido. Solo se permiten archivos PDF, JPG, JPEG o PNG.');
    }
    if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
      throw new Error('El archivo supera el tamaño máximo permitido (25 MB).');
    }

    const ocrProvider = options.ocrProvider ?? runLocalOcr;
    const parsed =
      doc.fileType === 'pdf'
        ? await parsePdfFile(file, ocrProvider, options.onStage)
        : await parseImageFile(file, ocrProvider, options.onStage);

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

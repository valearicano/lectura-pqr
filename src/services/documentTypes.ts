export type DocumentProcessingStatus =
  | 'PENDIENTE'
  | 'PROCESANDO'
  | 'PROCESADO_CORRECTAMENTE'
  | 'REVISION_INDIVIDUAL'
  | 'OCR_BAJA_CALIDAD'
  | 'INFORMACION_INCOMPLETA'
  | 'ERROR_DE_LECTURA'
  | 'APROBADO'
  | 'LISTO_PARA_CLASIFICAR'
  | 'CLASIFICADO'
  | 'RECHAZADO';

export type ExtractionMethod =
  | 'PDF_TEXTO_DIGITAL'
  | 'OCR_PDF_ESCANEADO'
  | 'OCR_IMAGEN'
  | 'HIBRIDO_PDF_OCR'
  | 'FALLIDO';

export type ExtractionQuality = 'ALTA' | 'MEDIA' | 'BAJA';

export type ExpedienteSource = 'DOCUMENTO' | 'NOMBRE_ARCHIVO' | 'MANUAL' | 'NO_IDENTIFICADO';

export interface DocumentPageContent {
  pageNumber: number;
  text: string;
  method: 'PDF_TEXT' | 'OCR';
  ocrConfidence?: number;
  hasLowQualityOcr?: boolean;
}

export interface DocumentEvidenceRef {
  field: string;
  page: number;
  section?: string;
  excerpt: string;
}

export interface ContextualDate {
  value: string;
  context: string;
  page: number;
  isAnnex?: boolean;
}

export interface ContextualAmount {
  value: string;
  context: string;
  page: number;
  isAnnex?: boolean;
}

export interface ContextualReference {
  value: string;
  context: string;
  page: number;
  isAnnex?: boolean;
}

export interface ExtractedDocumentFields {
  numeroExpediente: string;
  expedienteFuente: ExpedienteSource;
  tipoDocumental: string;
  hechos: string;
  peticion: string;
  pretensiones: string;
  producto: string;
  fechas: ContextualDate[];
  valores: ContextualAmount[];
  tarjetaUltimos4: string[];
  cus: ContextualReference[];
  referencias: ContextualReference[];
  entidadRelacionada: string[];
  seccionesDetectadas: string[];
}

export interface ManualCorrectionEntry {
  timestamp: string;
  field: string;
  previousValue: string;
  newValue: string;
}

export interface GeminiExtractionTrace {
  used: boolean;
  reason?: string;
  timestamp?: string;
  error?: string;
}

export interface DocumentClassificationSummary {
  recordId: string;
  numeroExpediente: string;
  categoria: string;
  subcategoria: string;
  productoDetectado: string;
  tipoCaso?: string;
  requiereRevision: boolean;
  classifiedAt: string;
}

export interface DocumentRecord {
  /** Unique internal identifier (prevents collision even when filenames repeat) */
  id: string;
  fileName: string;
  /** Disambiguated display label when duplicate filenames exist in the same queue */
  displayFileName: string;
  fileType: 'pdf' | 'image';
  mimeType: string;
  fileSize: number;
  /** Original browser File object (kept in memory for viewer & reprocessing) */
  originalFile?: File;
  /** Object URL for previewing images or original file reference */
  previewUrl?: string;
  pageCount: number;
  pages: DocumentPageContent[];
  rawText: string;
  extractionMethod: ExtractionMethod;
  ocrAverageConfidence?: number;
  extractionQuality: ExtractionQuality;
  fields: ExtractedDocumentFields;
  structuredDescription: string;
  evidences: DocumentEvidenceRef[];
  alerts: string[];
  status: DocumentProcessingStatus;
  errorMessage?: string;
  geminiTrace: GeminiExtractionTrace;
  manualCorrections: ManualCorrectionEntry[];
  classificationResult?: DocumentClassificationSummary;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentTraceabilityMetadata {
  documentId: string;
  fileName: string;
  displayFileName: string;
  extractionMethod: ExtractionMethod;
  pageCount: number;
  sourcePages: number[];
  expedienteFuente: ExpedienteSource;
  tipoDocumental: string;
  extractionQuality: ExtractionQuality;
  ocrAverageConfidence?: number;
  geminiUsed: boolean;
  geminiReason?: string;
  manualCorrectionsCount: number;
  manualCorrections: ManualCorrectionEntry[];
  evidences: DocumentEvidenceRef[];
  approvedAt: string;
}

export interface DocumentBatchStats {
  total: number;
  pendientes: number;
  procesando: number;
  procesadosCorrectamente: number;
  requierenRevision: number;
  conErrores: number;
  aprobados: number;
  clasificados: number;
  rechazados: number;
}

export const DOCUMENT_STATUS_LABELS: Record<DocumentProcessingStatus, string> = {
  PENDIENTE: 'Pendiente',
  PROCESANDO: 'Procesando',
  PROCESADO_CORRECTAMENTE: 'Procesado correctamente',
  REVISION_INDIVIDUAL: 'Revisión individual',
  OCR_BAJA_CALIDAD: 'OCR de baja calidad',
  INFORMACION_INCOMPLETA: 'Información incompleta',
  ERROR_DE_LECTURA: 'Error de lectura',
  APROBADO: 'Aprobado',
  LISTO_PARA_CLASIFICAR: 'Listo para clasificar',
  CLASIFICADO: 'Clasificado',
  RECHAZADO: 'Rechazado'
};

/**
 * Only documents processed cleanly without blocking alerts, low OCR, incomplete info or errors
 * are eligible for mass approval.
 */
export function isDocumentEligibleForMassApproval(doc: DocumentRecord): boolean {
  if (doc.status !== 'PROCESADO_CORRECTAMENTE') return false;
  if (doc.extractionQuality === 'BAJA') return false;
  if (doc.errorMessage) return false;
  if (doc.alerts.length > 0) return false;
  if (!doc.structuredDescription || doc.structuredDescription.trim().length < 25) return false;
  return true;
}

/**
 * Computes live summary metrics across all queued documents.
 */
export function computeDocumentBatchStats(docs: DocumentRecord[]): DocumentBatchStats {
  const stats: DocumentBatchStats = {
    total: docs.length,
    pendientes: 0,
    procesando: 0,
    procesadosCorrectamente: 0,
    requierenRevision: 0,
    conErrores: 0,
    aprobados: 0,
    clasificados: 0,
    rechazados: 0
  };

  for (const doc of docs) {
    switch (doc.status) {
      case 'PENDIENTE':
        stats.pendientes++;
        break;
      case 'PROCESANDO':
        stats.procesando++;
        break;
      case 'PROCESADO_CORRECTAMENTE':
        stats.procesadosCorrectamente++;
        break;
      case 'REVISION_INDIVIDUAL':
      case 'OCR_BAJA_CALIDAD':
      case 'INFORMACION_INCOMPLETA':
        stats.requierenRevision++;
        break;
      case 'ERROR_DE_LECTURA':
        stats.conErrores++;
        break;
      case 'APROBADO':
      case 'LISTO_PARA_CLASIFICAR':
        stats.aprobados++;
        break;
      case 'CLASIFICADO':
        stats.clasificados++;
        break;
      case 'RECHAZADO':
        stats.rechazados++;
        break;
    }
  }

  return stats;
}

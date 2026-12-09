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
  | 'DOCX_TEXTO'
  | 'CORREO_EML'
  | 'CORREO_MSG'
  | 'CORREO_CON_ADJUNTOS'
  | 'FALLIDO';

export type ExtractionQuality = 'ALTA' | 'MEDIA' | 'BAJA';

export type ExpedienteSource = 'DOCUMENTO' | 'NOMBRE_ARCHIVO' | 'MANUAL' | 'NO_IDENTIFICADO';

export type AttachmentRole =
  | 'ESCRITO_CLIENTE'
  | 'SOPORTE_COMPROBANTE'
  | 'RESPUESTA_ANTERIOR_BANCO'
  | 'DOCUMENTO_COMPLEMENTARIO'
  | 'NO_COMPATIBLE';

export type AttachmentStatus =
  | 'PROCESADO_CORRECTAMENTE'
  | 'PROCESADO_CON_ALERTAS'
  | 'OCR_BAJA_CALIDAD'
  | 'NO_COMPATIBLE'
  | 'ERROR_DE_LECTURA';

export interface DocumentPageContent {
  pageNumber: number;
  text: string;
  method: 'PDF_TEXT' | 'OCR' | 'DOCX_TEXT' | 'EMAIL_TEXT';
  ocrConfidence?: number;
  hasLowQualityOcr?: boolean;
  pageError?: string;
}

export interface DocumentEvidenceRef {
  field: string;
  page: number;
  section?: string;
  excerpt: string;
  /** File name of origin (critical when combining email + multiple attachments) */
  sourceFile?: string;
}

export interface ContextualDate {
  value: string;
  context: string;
  page: number;
  isAnnex?: boolean;
  sourceFile?: string;
}

export interface ContextualAmount {
  value: string;
  context: string;
  page: number;
  isAnnex?: boolean;
  sourceFile?: string;
}

export interface ContextualReference {
  value: string;
  context: string;
  page: number;
  isAnnex?: boolean;
  sourceFile?: string;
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

export interface EmailMetadata {
  format: 'EML' | 'MSG';
  sender: string;
  recipients?: string;
  date: string;
  subject: string;
  bodyText: string;
}

export interface EmailAttachmentRecord {
  id: string;
  fileName: string;
  format: string;
  mimeType: string;
  size: number;
  fileType: 'pdf' | 'image' | 'docx' | 'unsupported';
  status: AttachmentStatus;
  readSummary: string;
  role: AttachmentRole;
  extractionMethod?: ExtractionMethod;
  pageCount: number;
  pages: DocumentPageContent[];
  failedPages: number[];
  rawText: string;
  ocrAverageConfidence?: number;
  detectedExpediente?: string;
  extractedFields?: ExtractedDocumentFields;
  evidences: DocumentEvidenceRef[];
  alerts: string[];
  errorMessage?: string;
  excludedDueToConflict?: boolean;
  /** Original File object kept in memory for interactive viewer */
  originalFile?: File;
  previewUrl?: string;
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
  fileType: 'pdf' | 'image' | 'docx' | 'email';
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
  /** Email-specific metadata when fileType === 'email' */
  emailMetadata?: EmailMetadata;
  /** Automatically extracted and processed attachments when fileType === 'email' */
  attachments?: EmailAttachmentRecord[];
  /** True when attachments contain distinct/conflicting expediente numbers */
  hasConflictingExpedientes?: boolean;
  detectedExpedientesList?: Array<{ expediente: string; sourceFile: string }>;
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
  emailSubject?: string;
  attachmentsSummary?: Array<{
    fileName: string;
    format: string;
    size: number;
    status: AttachmentStatus;
    role: AttachmentRole;
    pageCount: number;
  }>;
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

export const ATTACHMENT_STATUS_LABELS: Record<AttachmentStatus, string> = {
  PROCESADO_CORRECTAMENTE: 'Procesado correctamente',
  PROCESADO_CON_ALERTAS: 'Procesado con alertas',
  OCR_BAJA_CALIDAD: 'OCR de baja calidad',
  NO_COMPATIBLE: 'Formato no compatible',
  ERROR_DE_LECTURA: 'Error de lectura'
};

export const ATTACHMENT_ROLE_LABELS: Record<AttachmentRole, string> = {
  ESCRITO_CLIENTE: 'Escrito del cliente',
  SOPORTE_COMPROBANTE: 'Soporte / Comprobante',
  RESPUESTA_ANTERIOR_BANCO: 'Respuesta anterior del banco',
  DOCUMENTO_COMPLEMENTARIO: 'Documento complementario',
  NO_COMPATIBLE: 'Requiere revisión manual'
};

/**
 * Only documents processed cleanly without blocking alerts, low OCR, incomplete info,
 * conflicting expedientes, or failed/unsupported attachments are eligible for mass approval.
 */
export function isDocumentEligibleForMassApproval(doc: DocumentRecord): boolean {
  if (doc.status !== 'PROCESADO_CORRECTAMENTE') return false;
  if (doc.extractionQuality === 'BAJA') return false;
  if (doc.errorMessage) return false;
  if (doc.hasConflictingExpedientes) return false;
  if (doc.alerts.length > 0) return false;
  if (
    doc.attachments?.some(
      att =>
        att.status === 'ERROR_DE_LECTURA' ||
        att.status === 'NO_COMPATIBLE' ||
        att.status === 'OCR_BAJA_CALIDAD' ||
        att.excludedDueToConflict
    )
  ) {
    return false;
  }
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

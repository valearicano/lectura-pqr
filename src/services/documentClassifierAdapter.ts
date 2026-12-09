import { EnrichedPQRSRecord } from '../types';
import {
  DocumentRecord,
  DocumentTraceabilityMetadata
} from './documentTypes';
import {
  OrchestratorOptions,
  OrchestratorResult,
  runPQRSAnalysisPipeline
} from './analysisOrchestrator';
import { hashText, normalizeText } from './textNormalizer';
import { recordRequiresHumanReview } from './classifierEngine';

/**
 * Checks whether a DocumentRecord has been explicitly approved by the user
 * and is eligible to enter IRIS's existing classification pipeline.
 */
export function isDocumentReadyToClassify(doc: DocumentRecord): boolean {
  return (
    (doc.status === 'APROBADO' || doc.status === 'LISTO_PARA_CLASIFICAR') &&
    Boolean(doc.structuredDescription && doc.structuredDescription.trim().length > 0)
  );
}

/**
 * Adapts an approved DocumentRecord into the exact EnrichedPQRSRecord input format
 * expected by IRIS's existing classifier (`runPQRSAnalysisPipeline`) and Excel exporter (`excelService.ts`).
 *
 * Critical guarantees:
 * - Does NOT invent a second classifier.
 * - Gives priority to the approved structured description as `descripcion_original`.
 * - Populates ONLY standard base source columns (`NO_SS`, `SUBMOTIVO`, optional `NOMBRE_PRODUCTO`, `DESC_DETALLADA`)
 *   so the final Excel keeps the EXACT canonical structure without extra or renamed columns.
 * - Preserves full internal traceability metadata on `trazabilidad_documental`.
 */
export function adaptApprovedDocumentToPQRSRecord(
  doc: DocumentRecord,
  fallbackIndex = 1
): EnrichedPQRSRecord {
  const cleanExp = (doc.fields.numeroExpediente || '').trim();
  const numeroExpediente =
    cleanExp || `DOC-SIN-EXP-${String(fallbackIndex).padStart(3, '0')}`;

  const structuredDesc = doc.structuredDescription.trim();
  const resumen =
    doc.fields.tipoDocumental && doc.fields.tipoDocumental !== 'No identificado'
      ? doc.fields.tipoDocumental
      : doc.fields.peticion
      ? doc.fields.peticion.slice(0, 120)
      : 'Documento PQRS';

  const hasExpressProduct =
    Boolean(doc.fields.producto) &&
    doc.fields.producto !== 'No especificado expresamente';

  const columnasBase: Record<string, any> = {
    NO_SS: numeroExpediente,
    SUBMOTIVO: resumen,
    DESC_DETALLADA: structuredDesc
  };
  if (hasExpressProduct) {
    columnasBase['NOMBRE_PRODUCTO'] = doc.fields.producto;
  }

  const traceability: DocumentTraceabilityMetadata = {
    documentId: doc.id,
    fileName: doc.fileName,
    displayFileName: doc.displayFileName,
    extractionMethod: doc.extractionMethod,
    pageCount: doc.pageCount,
    sourcePages: doc.pages.map(p => p.pageNumber),
    expedienteFuente: doc.fields.expedienteFuente,
    tipoDocumental: doc.fields.tipoDocumental,
    extractionQuality: doc.extractionQuality,
    ocrAverageConfidence: doc.ocrAverageConfidence,
    geminiUsed: doc.geminiTrace.used,
    geminiReason: doc.geminiTrace.reason,
    manualCorrectionsCount: doc.manualCorrections.length,
    manualCorrections: [...doc.manualCorrections],
    evidences: [...doc.evidences],
    emailSubject: doc.emailMetadata?.subject,
    attachmentsSummary: doc.attachments?.map(att => ({
      fileName: att.fileName,
      format: att.format,
      size: att.size,
      status: att.status,
      role: att.role,
      pageCount: att.pageCount
    })),
    approvedAt: doc.updatedAt
  };

  return {
    id: `pqrs-${doc.id}`,
    numero_expediente: numeroExpediente,
    resumen_original: resumen,
    descripcion_original: structuredDesc,
    descripcion_normalizada: normalizeText(structuredDesc),
    fecha_carga: new Date().toISOString(),
    archivo_origen: doc.fileName,
    hash_descripcion: hashText(structuredDesc),
    columnas_adicionales: columnasBase,
    estado_procesamiento: 'PENDIENTE',
    trazabilidad_documental: traceability
  };
}

export interface ClassifyApprovedDocumentsResult {
  orchestratorResult: OrchestratorResult;
  updatedDocuments: DocumentRecord[];
  classifiedCount: number;
  skippedCount: number;
  errors: string[];
}

/**
 * Sends ONLY explicitly approved documents through IRIS's existing `runPQRSAnalysisPipeline`,
 * then binds each IRIS classification result back to its originating DocumentRecord for full traceability.
 */
export async function classifyApprovedDocumentsWithIRIS(
  allDocuments: DocumentRecord[],
  options: OrchestratorOptions = {}
): Promise<ClassifyApprovedDocumentsResult> {
  const approvedDocs = allDocuments.filter(isDocumentReadyToClassify);
  const skippedCount = allDocuments.length - approvedDocs.length;

  if (approvedDocs.length === 0) {
    throw new Error('No hay documentos aprobados listos para clasificar.');
  }

  const adaptedRecords = approvedDocs.map((doc, idx) =>
    adaptApprovedDocumentToPQRSRecord(doc, idx + 1)
  );

  // Run IRIS's exact existing classification pipeline — ZERO duplicate classifier logic
  const orchestratorResult = await runPQRSAnalysisPipeline(adaptedRecords, options);

  const classifiedById = new Map<string, EnrichedPQRSRecord>();
  for (const rec of orchestratorResult.records) {
    classifiedById.set(rec.id, rec);
  }

  const errors: string[] = [];
  const now = new Date().toISOString();

  const updatedDocuments = allDocuments.map(doc => {
    const expectedRecordId = `pqrs-${doc.id}`;
    const classified = classifiedById.get(expectedRecordId);
    if (!classified) return doc;

    if (!classified.analisis) {
      errors.push(`El documento ${doc.displayFileName} no recibió resultado de clasificación.`);
      return doc;
    }

    return {
      ...doc,
      status: 'CLASIFICADO' as const,
      updatedAt: now,
      classificationResult: {
        recordId: classified.id,
        numeroExpediente: classified.numero_expediente,
        categoria: classified.analisis.categoria_principal || classified.analisis.categoria,
        subcategoria: classified.analisis.subcategoria_ia || classified.analisis.subcategoria,
        productoDetectado: classified.analisis.producto_detectado || classified.analisis.producto || 'NO ESPECIFICADO',
        tipoCaso: classified.analisis.tipo_caso,
        requiereRevision: recordRequiresHumanReview(classified),
        classifiedAt: now
      }
    };
  });

  return {
    orchestratorResult,
    updatedDocuments,
    classifiedCount: orchestratorResult.records.length,
    skippedCount,
    errors
  };
}

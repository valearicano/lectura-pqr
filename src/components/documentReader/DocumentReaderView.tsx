import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  Loader2,
  Send,
  AlertCircle
} from 'lucide-react';
import { EnrichedPQRSRecord, SemanticGroup } from '../../types';
import {
  computeDocumentBatchStats,
  DocumentRecord,
  isDocumentEligibleForMassApproval
} from '../../services/documentTypes';
import {
  createQueuedDocumentRecords,
  processSingleDocumentFile
} from '../../services/documentParser';
import {
  classifyApprovedDocumentsWithIRIS,
  isDocumentReadyToClassify
} from '../../services/documentClassifierAdapter';
import { exportEnrichedExcel } from '../../services/excelService';
import { DocumentUpload } from './DocumentUpload';
import { DocumentProcessing } from './DocumentProcessing';
import { DocumentValidationTable } from './DocumentValidationTable';
import { DocumentReviewPanel } from './DocumentReviewPanel';

interface DocumentReaderViewProps {
  documents: DocumentRecord[];
  setDocuments: React.Dispatch<React.SetStateAction<DocumentRecord[]>>;
  existingRecords: EnrichedPQRSRecord[];
  onDocumentsClassified: (newRecords: EnrichedPQRSRecord[], newGroups: SemanticGroup[]) => void;
  onExcelDownloaded: () => void;
  onNavigate: (tab: string) => void;
}

export const DocumentReaderView: React.FC<DocumentReaderViewProps> = ({
  documents,
  setDocuments,
  existingRecords,
  onDocumentsClassified,
  onExcelDownloaded,
  onNavigate
}) => {
  const [isReading, setIsReading] = useState(false);
  const [activeStageLabel, setActiveStageLabel] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [reviewingDocId, setReviewingDocId] = useState<string | null>(null);
  const [isReprocessingId, setIsReprocessingId] = useState<string | null>(null);

  // Section 4: Classification state
  const [isClassifying, setIsClassifying] = useState(false);
  const [classificationStage, setClassificationStage] = useState('');
  const [sentToIrisCount, setSentToIrisCount] = useState(0);
  const [classificationErrors, setClassificationErrors] = useState<string[]>([]);

  const stats = useMemo(() => computeDocumentBatchStats(documents), [documents]);
  const approvedReadyDocs = useMemo(
    () => documents.filter(isDocumentReadyToClassify),
    [documents]
  );

  const reviewingDoc = useMemo(
    () => documents.find(d => d.id === reviewingDocId) || null,
    [documents, reviewingDocId]
  );

  const handleFilesAdded = (files: File[]) => {
    setDocuments(prev => {
      const queued = createQueuedDocumentRecords(files, prev);
      return [...prev, ...queued];
    });
  };

  const handleClearAll = () => {
    for (const d of documents) {
      if (d.previewUrl && typeof URL !== 'undefined') {
        try {
          URL.revokeObjectURL(d.previewUrl);
        } catch {
          // ignore
        }
      }
      if (d.attachments) {
        for (const att of d.attachments) {
          if (att.previewUrl && typeof URL !== 'undefined') {
            try {
              URL.revokeObjectURL(att.previewUrl);
            } catch {
              // ignore
            }
          }
        }
      }
    }
    setDocuments([]);
    setSelectedIds([]);
    setReviewingDocId(null);
    setClassificationErrors([]);
    setSentToIrisCount(0);
    setActiveStageLabel('');
  };

  const handleStartReading = async () => {
    const pendingSnapshot = documents.filter(d => d.status === 'PENDIENTE');
    if (pendingSnapshot.length === 0 || isReading) return;

    setIsReading(true);
    setClassificationErrors([]);

    try {
      for (let i = 0; i < pendingSnapshot.length; i++) {
        const target = pendingSnapshot[i];
        setActiveStageLabel(
          `Procesando ${i + 1} de ${pendingSnapshot.length}: ${target.displayFileName}`
        );

        setDocuments(prev =>
          prev.map(d => (d.id === target.id ? { ...d, status: 'PROCESANDO' } : d))
        );

        const processed = await processSingleDocumentFile(target, {
          enableGeminiBackup: true,
          onStage: (stage) =>
            setActiveStageLabel(
              `[${i + 1}/${pendingSnapshot.length}] ${target.displayFileName} — ${stage}`
            )
        });

        setDocuments(prev =>
          prev.map(d => (d.id === processed.id ? processed : d))
        );
      }
    } finally {
      setIsReading(false);
      setActiveStageLabel('');
    }
  };

  const handleReprocessDocument = async (docId: string) => {
    const target = documents.find(d => d.id === docId);
    if (!target || isReprocessingId) return;

    setIsReprocessingId(docId);
    setDocuments(prev =>
      prev.map(d => (d.id === docId ? { ...d, status: 'PROCESANDO' } : d))
    );

    try {
      const processed = await processSingleDocumentFile(target, {
        enableGeminiBackup: true
      });
      setDocuments(prev =>
        prev.map(d => (d.id === docId ? { ...processed, manualCorrections: target.manualCorrections } : d))
      );
    } finally {
      setIsReprocessingId(null);
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const handleApproveSelected = () => {
    const eligibleSet = new Set(
      documents
        .filter(d => selectedIds.includes(d.id) && isDocumentEligibleForMassApproval(d))
        .map(d => d.id)
    );
    if (eligibleSet.size === 0) return;

    const now = new Date().toISOString();
    setDocuments(prev =>
      prev.map(d =>
        eligibleSet.has(d.id)
          ? { ...d, status: 'APROBADO', updatedAt: now }
          : d
      )
    );
    setSelectedIds(prev => prev.filter(id => !eligibleSet.has(id)));
  };

  const updateSingleDoc = (updated: DocumentRecord, closeAfter = false) => {
    setDocuments(prev => prev.map(d => (d.id === updated.id ? updated : d)));
    if (closeAfter) {
      setReviewingDocId(null);
    }
  };

  const handleClassifyApproved = async () => {
    if (approvedReadyDocs.length === 0 || isClassifying) return;

    setIsClassifying(true);
    setClassificationErrors([]);
    setSentToIrisCount(approvedReadyDocs.length);
    setClassificationStage(`Enviando ${approvedReadyDocs.length} expedientes aprobados al clasificador de IRIS...`);

    try {
      const result = await classifyApprovedDocumentsWithIRIS(documents, {
        onProgress: (prog) => {
          setClassificationStage(`${prog.faseActual} (${prog.porcentaje}%)`);
        }
      });

      setDocuments(result.updatedDocuments);
      setClassificationErrors(result.errors);
      onDocumentsClassified(
        result.orchestratorResult.records,
        result.orchestratorResult.groups
      );
    } catch (err: any) {
      setClassificationErrors([
        err?.message || 'Error inesperado al enviar los documentos al clasificador de IRIS.'
      ]);
    } finally {
      setIsClassifying(false);
      setClassificationStage('');
    }
  };

  const canDownloadExcel = existingRecords.length > 0;

  return (
    <div className="space-y-6">
      {/* Page Title */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0B1330]">
            Lector Documental
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Extrae y organiza hechos, peticiones, productos y evidencias desde PDF, imágenes, DOCX y correos EML/MSG con lectura automática de adjuntos antes de clasificar con el motor oficial de IRIS.
          </p>
        </div>
      </div>

      {/* Section 1: Upload */}
      <DocumentUpload
        totalQueued={documents.length}
        pendingCount={stats.pendientes}
        isReading={isReading}
        onFilesAdded={handleFilesAdded}
        onStartReading={handleStartReading}
        onClearAll={handleClearAll}
      />

      {/* Section 2: Processing */}
      <DocumentProcessing
        stats={stats}
        isReading={isReading}
        activeStageLabel={activeStageLabel}
      />

      {/* Section 3: Hybrid Validation Table */}
      <DocumentValidationTable
        documents={documents}
        selectedIds={selectedIds}
        onToggleSelect={handleToggleSelect}
        onSelectAllEligible={(ids) => setSelectedIds(ids)}
        onClearSelection={() => setSelectedIds([])}
        onApproveSelected={handleApproveSelected}
        onOpenReview={(docId) => setReviewingDocId(docId)}
      />

      {/* Section 4: Classification with existing IRIS engine */}
      <section
        aria-labelledby="doc-classify-heading"
        className="bg-white rounded-xl border border-slate-200 p-6"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 id="doc-classify-heading" className="text-base font-semibold text-[#0B1330]">
              4. Clasificación con el motor actual de IRIS
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Solo los documentos aprobados se envían al clasificador vigente de IRIS y se integran al mismo flujo de expedientes y Excel oficial.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={approvedReadyDocs.length === 0 || isClassifying || isReading}
              onClick={handleClassifyApproved}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#2F6BFF] rounded-lg hover:bg-[#1E56E8] transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              {isClassifying ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="w-4 h-4" aria-hidden="true" />
              )}
              {isClassifying
                ? 'Clasificando con IRIS...'
                : `Clasificar documentos aprobados (${approvedReadyDocs.length})`}
            </button>

            {stats.clasificados > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('expedientes')}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-[#0B1330] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  Ver en Expedientes
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  disabled={!canDownloadExcel}
                  title={canDownloadExcel ? 'Descargar Excel oficial de IRIS' : 'Primero clasifica expedientes'}
                  onClick={() => {
                    exportEnrichedExcel(existingRecords);
                    onExcelDownloaded();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  Descargar Excel
                </button>
              </>
            )}
          </div>
        </div>

        {/* Classification Indicators */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-5">
          <div className="rounded-lg border border-slate-200 bg-[#F5F7FC]/60 px-4 py-3">
            <div className="text-xs text-slate-600">Aprobados listos para clasificar</div>
            <div className="text-xl font-bold text-[#0B1330] tabular-nums mt-0.5">
              {approvedReadyDocs.length}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-[#F5F7FC]/60 px-4 py-3">
            <div className="text-xs text-slate-600">Enviados al motor de IRIS (último lote)</div>
            <div className="text-xl font-bold text-[#2F6BFF] tabular-nums mt-0.5">
              {sentToIrisCount}
            </div>
          </div>

          <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-4 py-3">
            <div className="text-xs text-emerald-800">Expedientes clasificados</div>
            <div className="text-xl font-bold text-emerald-700 tabular-nums mt-0.5 flex items-center gap-1.5">
              {stats.clasificados > 0 && <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />}
              <span>{stats.clasificados}</span>
            </div>
          </div>
        </div>

        {classificationStage && (
          <p className="text-xs text-[#2F6BFF] font-medium mt-3">{classificationStage}</p>
        )}

        {classificationErrors.length > 0 && (
          <div
            role="alert"
            className="mt-4 p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 space-y-1"
          >
            <div className="font-semibold flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" aria-hidden="true" />
              Reporte de errores de clasificación
            </div>
            <ul className="list-disc pl-5 space-y-0.5">
              {classificationErrors.map((err, idx) => (
                <li key={idx}>{err}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Individual Review Modal */}
      {reviewingDoc && (
        <DocumentReviewPanel
          document={reviewingDoc}
          isReprocessing={isReprocessingId === reviewingDoc.id}
          onClose={() => setReviewingDocId(null)}
          onSaveChanges={(updated) => updateSingleDoc(updated, false)}
          onApprove={(updated) => updateSingleDoc(updated, true)}
          onMarkForReview={(updated) => updateSingleDoc(updated, true)}
          onReject={(updated) => updateSingleDoc(updated, true)}
          onReprocess={handleReprocessDocument}
        />
      )}
    </div>
  );
};

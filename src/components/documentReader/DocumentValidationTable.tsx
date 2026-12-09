import React, { useMemo, useState } from 'react';
import {
  CheckSquare,
  Eye,
  Search,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock
} from 'lucide-react';
import {
  DOCUMENT_STATUS_LABELS,
  DocumentProcessingStatus,
  DocumentRecord,
  isDocumentEligibleForMassApproval
} from '../../services/documentTypes';

interface DocumentValidationTableProps {
  documents: DocumentRecord[];
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onSelectAllEligible: (ids: string[]) => void;
  onClearSelection: () => void;
  onApproveSelected: () => void;
  onOpenReview: (docId: string) => void;
}

type StatusFilter =
  | 'TODOS'
  | 'PROCESADO_CORRECTAMENTE'
  | 'REQUIERE_REVISION'
  | 'OCR_BAJA_CALIDAD'
  | 'INFORMACION_INCOMPLETA'
  | 'ERROR_DE_LECTURA'
  | 'APROBADO'
  | 'CLASIFICADO'
  | 'RECHAZADO';

function renderStatusText(status: DocumentProcessingStatus) {
  const label = DOCUMENT_STATUS_LABELS[status];
  switch (status) {
    case 'PROCESADO_CORRECTAMENTE':
    case 'APROBADO':
    case 'LISTO_PARA_CLASIFICAR':
    case 'CLASIFICADO':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case 'REVISION_INDIVIDUAL':
    case 'OCR_BAJA_CALIDAD':
    case 'INFORMACION_INCOMPLETA':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case 'ERROR_DE_LECTURA':
    case 'RECHAZADO':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
          <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
  }
}

function getMethodShortLabel(doc: DocumentRecord): string {
  switch (doc.extractionMethod) {
    case 'PDF_TEXTO_DIGITAL':
      return `PDF texto (${doc.pageCount || 1} pág.)`;
    case 'OCR_PDF_ESCANEADO':
      return `OCR PDF (${doc.ocrAverageConfidence ?? 0}%)`;
    case 'HIBRIDO_PDF_OCR':
      return `PDF + OCR (${doc.pageCount || 1} pág.)`;
    case 'OCR_IMAGEN':
      return `OCR imagen (${doc.ocrAverageConfidence ?? 0}%)`;
    case 'DOCX_TEXTO':
      return `DOCX (${doc.pageCount || 1} pág.)`;
    case 'CORREO_EML':
      return 'Correo EML';
    case 'CORREO_MSG':
      return 'Correo MSG';
    case 'CORREO_CON_ADJUNTOS': {
      const attCount = doc.attachments?.length || 0;
      return `Correo + ${attCount} ${attCount === 1 ? 'adjunto' : 'adjuntos'}`;
    }
    case 'FALLIDO':
      return 'Error de lectura';
  }
}

export const DocumentValidationTable: React.FC<DocumentValidationTableProps> = ({
  documents,
  selectedIds,
  onToggleSelect,
  onSelectAllEligible,
  onClearSelection,
  onApproveSelected,
  onOpenReview
}) => {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('TODOS');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter(doc => {
      if (statusFilter === 'PROCESADO_CORRECTAMENTE' && doc.status !== 'PROCESADO_CORRECTAMENTE') return false;
      if (
        statusFilter === 'REQUIERE_REVISION' &&
        doc.status !== 'REVISION_INDIVIDUAL' &&
        doc.status !== 'OCR_BAJA_CALIDAD' &&
        doc.status !== 'INFORMACION_INCOMPLETA'
      ) {
        return false;
      }
      if (statusFilter === 'OCR_BAJA_CALIDAD' && doc.status !== 'OCR_BAJA_CALIDAD') return false;
      if (statusFilter === 'INFORMACION_INCOMPLETA' && doc.status !== 'INFORMACION_INCOMPLETA') return false;
      if (statusFilter === 'ERROR_DE_LECTURA' && doc.status !== 'ERROR_DE_LECTURA') return false;
      if (statusFilter === 'APROBADO' && doc.status !== 'APROBADO' && doc.status !== 'LISTO_PARA_CLASIFICAR') return false;
      if (statusFilter === 'CLASIFICADO' && doc.status !== 'CLASIFICADO') return false;
      if (statusFilter === 'RECHAZADO' && doc.status !== 'RECHAZADO') return false;

      if (!q) return true;
      return (
        doc.displayFileName.toLowerCase().includes(q) ||
        (doc.fields.numeroExpediente || '').toLowerCase().includes(q) ||
        (doc.fields.tipoDocumental || '').toLowerCase().includes(q) ||
        (doc.structuredDescription || '').toLowerCase().includes(q)
      );
    });
  }, [documents, statusFilter, searchQuery]);

  const eligibleVisibleIds = useMemo(
    () => filteredDocs.filter(isDocumentEligibleForMassApproval).map(d => d.id),
    [filteredDocs]
  );

  const selectedEligibleCount = useMemo(
    () =>
      documents.filter(d => selectedIds.includes(d.id) && isDocumentEligibleForMassApproval(d)).length,
    [documents, selectedIds]
  );

  const filterButtons: Array<{ id: StatusFilter; label: string }> = [
    { id: 'TODOS', label: 'Todos' },
    { id: 'PROCESADO_CORRECTAMENTE', label: 'Procesados OK' },
    { id: 'REQUIERE_REVISION', label: 'Requieren revisión' },
    { id: 'OCR_BAJA_CALIDAD', label: 'OCR baja calidad' },
    { id: 'INFORMACION_INCOMPLETA', label: 'Incompletos' },
    { id: 'ERROR_DE_LECTURA', label: 'Con error' },
    { id: 'APROBADO', label: 'Aprobados' },
    { id: 'CLASIFICADO', label: 'Clasificados' }
  ];

  return (
    <section
      aria-labelledby="doc-validation-heading"
      className="bg-white rounded-xl border border-slate-200 p-6"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-4">
        <div>
          <h2 id="doc-validation-heading" className="text-base font-semibold text-[#0B1330]">
            3. Validación previa a clasificación
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Ningún documento se clasifica automáticamente. Aprueba en lote los documentos sin alertas o abre el detalle individual para editar y validar.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={eligibleVisibleIds.length === 0}
            onClick={() => {
              if (selectedEligibleCount === eligibleVisibleIds.length && eligibleVisibleIds.length > 0) {
                onClearSelection();
              } else {
                onSelectAllEligible(eligibleVisibleIds);
              }
            }}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            {selectedEligibleCount === eligibleVisibleIds.length && eligibleVisibleIds.length > 0
              ? 'Deseleccionar elegibles'
              : `Seleccionar elegibles (${eligibleVisibleIds.length})`}
          </button>

          <button
            type="button"
            disabled={selectedEligibleCount === 0}
            onClick={onApproveSelected}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
          >
            <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
            Aprobar seleccionados ({selectedEligibleCount})
          </button>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4 pb-4 border-b border-slate-100">
        <div className="flex flex-wrap items-center gap-1 bg-[#F5F7FC] p-1 rounded-lg">
          {filterButtons.map(btn => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setStatusFilter(btn.id)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === btn.id
                  ? 'bg-white text-[#0B1330] shadow-xs'
                  : 'text-slate-600 hover:text-[#0B1330]'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72 shrink-0">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar archivo, expediente o texto..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF]"
          />
        </div>
      </div>

      {/* Empty State */}
      {documents.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">
          Aún no hay documentos en la bandeja de validación. Sube archivos PDF o imágenes arriba e inicia la lectura.
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">
          No hay documentos que coincidan con el filtro seleccionado.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600 bg-[#F5F7FC]/70">
                <th className="py-2.5 px-3 w-10">Sel.</th>
                <th className="py-2.5 px-3">Archivo</th>
                <th className="py-2.5 px-3">Expediente</th>
                <th className="py-2.5 px-3">Tipo documental</th>
                <th className="py-2.5 px-3">Lectura</th>
                <th className="py-2.5 px-3">Calidad</th>
                <th className="py-2.5 px-3 min-w-[260px]">Descripción estructurada</th>
                <th className="py-2.5 px-3">Estado</th>
                <th className="py-2.5 px-3 text-right">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredDocs.map(doc => {
                const eligible = isDocumentEligibleForMassApproval(doc);
                const isSelected = selectedIds.includes(doc.id);
                return (
                  <tr key={doc.id} className="hover:bg-[#F5F7FC]/50 transition-colors align-top">
                    <td className="py-3 px-3">
                      <input
                        type="checkbox"
                        aria-label={`Seleccionar ${doc.displayFileName}`}
                        checked={isSelected}
                        disabled={!eligible}
                        title={
                          eligible
                            ? 'Elegible para aprobación masiva'
                            : 'Requiere revisión individual (no elegible para aprobación masiva)'
                        }
                        onChange={() => onToggleSelect(doc.id)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#2F6BFF] focus:ring-[#2F6BFF] disabled:opacity-35 disabled:cursor-not-allowed"
                      />
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[#0B1330] max-w-[190px] truncate" title={doc.displayFileName}>
                        {doc.displayFileName}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {doc.fileType === 'email'
                          ? doc.emailMetadata?.format || 'CORREO'
                          : doc.fileType.toUpperCase()}{' '}
                        · {Math.max(1, Math.round(doc.fileSize / 1024))} KB
                        {doc.attachments && doc.attachments.length > 0
                          ? ` · ${doc.attachments.length} adj.`
                          : ''}
                        {doc.geminiTrace.used ? ' · Respaldo IA' : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px]">
                      {doc.fields.numeroExpediente ? (
                        <div>
                          <div className="font-semibold text-[#0B1330]">{doc.fields.numeroExpediente}</div>
                          <div className="font-sans text-[11px] text-slate-500">
                            {doc.fields.expedienteFuente === 'NOMBRE_ARCHIVO'
                              ? 'Del nombre de archivo'
                              : doc.fields.expedienteFuente === 'MANUAL'
                              ? 'Editado manualmente'
                              : 'Del documento'}
                          </div>
                        </div>
                      ) : (
                        <span className="font-sans text-amber-700">Sin expediente</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-slate-700">
                      {doc.fields.tipoDocumental}
                    </td>
                    <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                      {doc.status === 'PENDIENTE'
                        ? 'En espera'
                        : doc.status === 'PROCESANDO'
                        ? 'Leyendo...'
                        : getMethodShortLabel(doc)}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`font-semibold ${
                          doc.extractionQuality === 'ALTA'
                            ? 'text-emerald-700'
                            : doc.extractionQuality === 'MEDIA'
                            ? 'text-amber-700'
                            : 'text-red-700'
                        }`}
                      >
                        {doc.status === 'PENDIENTE' || doc.status === 'PROCESANDO' ? '—' : doc.extractionQuality}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      {doc.structuredDescription ? (
                        <p className="text-slate-700 line-clamp-2 leading-relaxed">
                          {doc.structuredDescription.replace(/\s+/g, ' ')}
                        </p>
                      ) : (
                        <span className="text-slate-400 italic">
                          {doc.errorMessage || 'Sin descripción extraída todavía'}
                        </span>
                      )}
                      {doc.alerts.length > 0 && (
                        <p className="text-[11px] text-amber-700 mt-1 line-clamp-1" title={doc.alerts.join(' | ')}>
                          Alerta: {doc.alerts[0]}
                        </p>
                      )}
                      {doc.classificationResult && (
                        <p className="text-[11px] text-[#2F6BFF] font-medium mt-1">
                          IRIS: {doc.classificationResult.categoria} &gt; {doc.classificationResult.subcategoria}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {renderStatusText(doc.status)}
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onOpenReview(doc.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#2F6BFF] hover:bg-[#2F6BFF]/8 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                        Revisar detalle
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

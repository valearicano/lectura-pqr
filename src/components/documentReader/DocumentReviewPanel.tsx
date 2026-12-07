import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  CheckCircle2,
  Save,
  RefreshCw,
  AlertTriangle,
  XCircle,
  FileText,
  Eye,
  RotateCcw
} from 'lucide-react';
import {
  DOCUMENT_STATUS_LABELS,
  DocumentRecord,
  ManualCorrectionEntry
} from '../../services/documentTypes';
import { loadPdfJs } from '../../services/documentParser';
import { buildStructuredDescription } from '../../services/structuredDescriptionBuilder';

interface DocumentReviewPanelProps {
  document: DocumentRecord;
  isReprocessing: boolean;
  onClose: () => void;
  onSaveChanges: (updated: DocumentRecord) => void;
  onApprove: (updated: DocumentRecord) => void;
  onMarkForReview: (updated: DocumentRecord) => void;
  onReject: (updated: DocumentRecord) => void;
  onReprocess: (docId: string) => void;
}

export const DocumentReviewPanel: React.FC<DocumentReviewPanelProps> = ({
  document: doc,
  isReprocessing,
  onClose,
  onSaveChanges,
  onApprove,
  onMarkForReview,
  onReject,
  onReprocess
}) => {
  const [viewerTab, setViewerTab] = useState<'document' | 'rawText'>('document');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalViewerPages, setTotalViewerPages] = useState<number>(Math.max(1, doc.pageCount || 1));
  const [zoom, setZoom] = useState<number>(1.15);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Editable form fields
  const [numeroExpediente, setNumeroExpediente] = useState(doc.fields.numeroExpediente);
  const [tipoDocumental, setTipoDocumental] = useState(doc.fields.tipoDocumental);
  const [producto, setProducto] = useState(doc.fields.producto);
  const [hechos, setHechos] = useState(doc.fields.hechos);
  const [peticion, setPeticion] = useState(doc.fields.peticion);
  const [pretensiones, setPretensiones] = useState(doc.fields.pretensiones);
  const [structuredDescription, setStructuredDescription] = useState(doc.structuredDescription);

  // Sync local form state when doc changes (e.g., after reprocessing)
  useEffect(() => {
    setNumeroExpediente(doc.fields.numeroExpediente);
    setTipoDocumental(doc.fields.tipoDocumental);
    setProducto(doc.fields.producto);
    setHechos(doc.fields.hechos);
    setPeticion(doc.fields.peticion);
    setPretensiones(doc.fields.pretensiones);
    setStructuredDescription(doc.structuredDescription);
    setCurrentPage(1);
    setTotalViewerPages(Math.max(1, doc.pageCount || 1));
  }, [doc.id, doc.updatedAt]);

  // Render PDF page into canvas when viewing PDF
  useEffect(() => {
    let cancelled = false;

    async function renderPdfPage() {
      if (viewerTab !== 'document' || doc.fileType !== 'pdf' || !doc.originalFile) return;
      try {
        setViewerError(null);
        const pdfjs = await loadPdfJs();
        const buffer = await doc.originalFile.arrayBuffer();
        if (cancelled) return;

        const pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
        if (cancelled) return;

        setTotalViewerPages(pdf.numPages || 1);
        const safePage = Math.max(1, Math.min(currentPage, pdf.numPages || 1));
        const page = await pdf.getPage(safePage);
        if (cancelled) return;

        const viewport = page.getViewport({ scale: zoom });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
      } catch (err: any) {
        if (!cancelled) {
          setViewerError(err?.message || 'No fue posible previsualizar la página del PDF.');
        }
      }
    }

    void renderPdfPage();
    return () => {
      cancelled = true;
    };
  }, [viewerTab, doc.id, doc.fileType, doc.originalFile, currentPage, zoom]);

  const buildUpdatedRecord = (targetStatus?: DocumentRecord['status']): DocumentRecord => {
    const now = new Date().toISOString();
    const newCorrections: ManualCorrectionEntry[] = [];

    const track = (field: string, prevVal: string, nextVal: string) => {
      if (prevVal.trim() !== nextVal.trim()) {
        newCorrections.push({
          timestamp: now,
          field,
          previousValue: prevVal,
          newValue: nextVal
        });
      }
    };

    track('Número de expediente', doc.fields.numeroExpediente, numeroExpediente);
    track('Tipo documental', doc.fields.tipoDocumental, tipoDocumental);
    track('Producto', doc.fields.producto, producto);
    track('Hechos', doc.fields.hechos, hechos);
    track('Petición', doc.fields.peticion, peticion);
    track('Pretensiones', doc.fields.pretensiones, pretensiones);
    track('Descripción estructurada', doc.structuredDescription, structuredDescription);

    const expedienteChanged = doc.fields.numeroExpediente.trim() !== numeroExpediente.trim();

    const updatedFields = {
      ...doc.fields,
      numeroExpediente: numeroExpediente.trim(),
      expedienteFuente: expedienteChanged
        ? ('MANUAL' as const)
        : doc.fields.expedienteFuente,
      tipoDocumental: tipoDocumental.trim() || 'No identificado',
      producto: producto.trim() || 'No especificado expresamente',
      hechos: hechos.trim(),
      peticion: peticion.trim(),
      pretensiones: pretensiones.trim()
    };

    const nextDescription =
      structuredDescription.trim() ||
      buildStructuredDescription(updatedFields, doc.evidences);

    const remainingAlerts =
      targetStatus === 'APROBADO'
        ? []
        : doc.alerts.filter(a => {
            if (updatedFields.numeroExpediente && a.includes('No se encontró número de expediente')) return false;
            if (updatedFields.hechos.length >= 20 && a.includes('No se identificaron hechos')) return false;
            if (
              (updatedFields.peticion.length >= 15 || updatedFields.pretensiones.length >= 15) &&
              a.includes('No se identificó con claridad la petición')
            ) {
              return false;
            }
            return true;
          });

    return {
      ...doc,
      fields: updatedFields,
      structuredDescription: nextDescription,
      alerts: remainingAlerts,
      status: targetStatus ?? doc.status,
      manualCorrections: [...doc.manualCorrections, ...newCorrections],
      updatedAt: now
    };
  };

  const handleRegenerateDescription = () => {
    const tempFields = {
      ...doc.fields,
      numeroExpediente: numeroExpediente.trim(),
      tipoDocumental: tipoDocumental.trim() || 'No identificado',
      producto: producto.trim() || 'No especificado expresamente',
      hechos: hechos.trim(),
      peticion: peticion.trim(),
      pretensiones: pretensiones.trim()
    };
    setStructuredDescription(buildStructuredDescription(tempFields, doc.evidences));
  };

  const activePageText = doc.pages.find(p => p.pageNumber === currentPage) || doc.pages[0];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-review-title"
      className="fixed inset-0 z-50 bg-[#0B1330]/60 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-[1360px] h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 bg-[#F5F7FC]/70">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 id="doc-review-title" className="text-base font-bold text-[#0B1330] truncate">
                {doc.displayFileName}
              </h2>
              <span className="text-xs text-slate-500">·</span>
              <span className="text-xs font-medium text-slate-700">
                {DOCUMENT_STATUS_LABELS[doc.status]}
              </span>
              <span className="text-xs text-slate-500">·</span>
              <span className="text-xs text-slate-600 tabular-nums">
                Calidad: <strong className="text-[#0B1330]">{doc.extractionQuality}</strong>
              </span>
              {doc.geminiTrace.used && (
                <>
                  <span className="text-xs text-slate-500">·</span>
                  <span className="text-xs font-medium text-[#2F6BFF]">
                    Respaldo Gemini usado
                  </span>
                </>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Revisa el documento original, ajusta cualquier campo extraído si es necesario y aprueba antes de enviar al clasificador de IRIS.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar panel de revisión"
            className="p-2 text-slate-500 hover:text-[#0B1330] hover:bg-slate-200/60 rounded-lg transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Main 2-Column Split */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 overflow-hidden">
          {/* LEFT COLUMN: Original Viewer & Extracted Text */}
          <div className="lg:col-span-5 flex flex-col min-h-0 bg-slate-50">
            <div className="px-4 py-2.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
                <button
                  type="button"
                  onClick={() => setViewerTab('document')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    viewerTab === 'document' ? 'bg-white text-[#0B1330] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  Documento original
                </button>
                <button
                  type="button"
                  onClick={() => setViewerTab('rawText')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    viewerTab === 'rawText' ? 'bg-white text-[#0B1330] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                  Texto extraído
                </button>
              </div>

              <div className="flex items-center gap-2">
                {totalViewerPages > 1 && (
                  <div className="flex items-center gap-1 text-xs text-slate-700 tabular-nums">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      aria-label="Página anterior"
                      className="p-1 rounded hover:bg-slate-100 disabled:opacity-35"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span>
                      Pág. {currentPage}/{totalViewerPages}
                    </span>
                    <button
                      type="button"
                      disabled={currentPage >= totalViewerPages}
                      onClick={() => setCurrentPage(p => Math.min(totalViewerPages, p + 1))}
                      aria-label="Página siguiente"
                      className="p-1 rounded hover:bg-slate-100 disabled:opacity-35"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {viewerTab === 'document' && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setZoom(z => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
                      aria-label="Reducir zoom"
                      className="p-1 text-slate-600 hover:bg-slate-100 rounded"
                    >
                      <ZoomOut className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoom(z => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
                      aria-label="Aumentar zoom"
                      className="p-1 text-slate-600 hover:bg-slate-100 rounded"
                    >
                      <ZoomIn className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-auto p-4">
              {viewerTab === 'document' ? (
                doc.fileType === 'pdf' ? (
                  doc.originalFile ? (
                    viewerError ? (
                      <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                        {viewerError}
                      </div>
                    ) : (
                      <div className="flex justify-center">
                        <canvas
                          ref={canvasRef}
                          className="max-w-none shadow-sm border border-slate-200 bg-white rounded"
                        />
                      </div>
                    )
                  ) : (
                    <div className="p-6 text-center text-xs text-slate-500">
                      Vista previa PDF no disponible para este registro. Consulta la pestaña &ldquo;Texto extraído&rdquo;.
                    </div>
                  )
                ) : doc.previewUrl ? (
                  <div className="flex justify-center">
                    <img
                      src={doc.previewUrl}
                      alt={`Vista previa de ${doc.displayFileName}`}
                      referrerPolicy="no-referrer"
                      style={{ width: `${Math.round(zoom * 85)}%` }}
                      className="max-w-none border border-slate-200 bg-white rounded shadow-sm"
                    />
                  </div>
                ) : (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Vista previa de imagen no disponible. Consulta la pestaña &ldquo;Texto extraído&rdquo;.
                  </div>
                )
              ) : (
                <div className="space-y-3">
                  {activePageText && (
                    <div className="text-xs text-slate-600 flex items-center justify-between bg-white border border-slate-200 rounded-lg px-3 py-2">
                      <span>
                        Página {activePageText.pageNumber} · Método:{' '}
                        <strong>{activePageText.method === 'PDF_TEXT' ? 'Texto digital PDF' : 'OCR local'}</strong>
                      </span>
                      {typeof activePageText.ocrConfidence === 'number' && (
                        <span className="tabular-nums">
                          Confianza OCR: <strong>{activePageText.ocrConfidence}%</strong>
                        </span>
                      )}
                    </div>
                  )}
                  <pre className="whitespace-pre-wrap font-mono text-xs text-slate-800 bg-white border border-slate-200 rounded-lg p-4 leading-relaxed">
                    {activePageText?.text || doc.rawText || 'No se extrajo texto legible de este documento.'}
                  </pre>
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: Editable Extracted Information, Evidences & Traceability */}
          <div className="lg:col-span-7 overflow-y-auto p-6 space-y-5 bg-white">
            {/* Alerts / Errors */}
            {(doc.alerts.length > 0 || doc.errorMessage) && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                  Alertas detectadas durante la extracción
                </div>
                <ul className="list-disc pl-5 space-y-0.5 text-amber-800">
                  {doc.errorMessage && <li>{doc.errorMessage}</li>}
                  {doc.alerts.map((al, i) => (
                    <li key={i}>{al}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Primary Metadata Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Número de expediente
                </label>
                <input
                  type="text"
                  value={numeroExpediente}
                  onChange={(e) => setNumeroExpediente(e.target.value)}
                  placeholder="Ej. EXP-2026-001"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF]"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Fuente:{' '}
                  {doc.fields.expedienteFuente === 'DOCUMENTO'
                    ? 'Contenido del documento'
                    : doc.fields.expedienteFuente === 'NOMBRE_ARCHIVO'
                    ? 'Nombre del archivo'
                    : doc.fields.expedienteFuente === 'MANUAL'
                    ? 'Editado manualmente'
                    : 'No identificado'}
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tipo documental
                </label>
                <input
                  type="text"
                  value={tipoDocumental}
                  onChange={(e) => setTipoDocumental(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Producto detectado (expreso)
                </label>
                <input
                  type="text"
                  value={producto}
                  onChange={(e) => setProducto(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF]"
                />
              </div>
            </div>

            {/* Extracted Narrative Fields */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Hechos identificados
                </label>
                <textarea
                  rows={3}
                  value={hechos}
                  onChange={(e) => setHechos(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF] leading-relaxed"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Petición identificada
                  </label>
                  <textarea
                    rows={3}
                    value={peticion}
                    onChange={(e) => setPeticion(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF] leading-relaxed"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Pretensiones identificadas
                  </label>
                  <textarea
                    rows={3}
                    value={pretensiones}
                    onChange={(e) => setPretensiones(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF] leading-relaxed"
                  />
                </div>
              </div>
            </div>

            {/* Structured Description sent to IRIS */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-xs font-semibold text-[#0B1330]">
                  Descripción estructurada completa (entrada al clasificador IRIS)
                </label>
                <button
                  type="button"
                  onClick={handleRegenerateDescription}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2F6BFF] hover:underline"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Regenerar desde campos
                </button>
              </div>
              <textarea
                rows={6}
                value={structuredDescription}
                onChange={(e) => setStructuredDescription(e.target.value)}
                className="w-full px-3 py-2.5 text-xs border border-slate-300 rounded-lg bg-[#F5F7FC]/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2F6BFF]/30 focus:border-[#2F6BFF] leading-relaxed"
              />
            </div>

            {/* Extracted Factual Anchors (Dates, Values, Card last 4, CUS, References, Entities) */}
            <div className="border-t border-slate-200 pt-4 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <h3 className="font-semibold text-[#0B1330] mb-1.5">Fechas y valores encontrados</h3>
                {doc.fields.fechas.length === 0 && doc.fields.valores.length === 0 ? (
                  <p className="text-slate-500">Sin fechas ni valores identificados.</p>
                ) : (
                  <ul className="space-y-1 text-slate-700">
                    {doc.fields.fechas.slice(0, 5).map((d, i) => (
                      <li key={`d-${i}`}>
                        <span className="font-mono font-semibold">{d.value}</span>{' '}
                        <span className="text-slate-500">
                          (Pág. {d.page}{d.isAnnex ? ' · Anexo' : ''})
                        </span>
                        {d.context ? ` — ${d.context}` : ''}
                      </li>
                    ))}
                    {doc.fields.valores.slice(0, 5).map((v, i) => (
                      <li key={`v-${i}`}>
                        <span className="font-mono font-semibold">{v.value}</span>{' '}
                        <span className="text-slate-500">
                          (Pág. {v.page}{v.isAnnex ? ' · Anexo' : ''})
                        </span>
                        {v.context ? ` — ${v.context}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="font-semibold text-[#0B1330] mb-1.5">Referencias, tarjeta y entidades</h3>
                <div className="space-y-1 text-slate-700">
                  <div>
                    <span className="text-slate-500">Tarjeta (últimos 4):</span>{' '}
                    {doc.fields.tarjetaUltimos4.length > 0
                      ? doc.fields.tarjetaUltimos4.map(d => `****${d}`).join(', ')
                      : 'No mencionada'}
                  </div>
                  <div>
                    <span className="text-slate-500">CUS:</span>{' '}
                    {doc.fields.cus.length > 0
                      ? doc.fields.cus.map(c => c.value).join(', ')
                      : 'No mencionado'}
                  </div>
                  <div>
                    <span className="text-slate-500">Referencias:</span>{' '}
                    {doc.fields.referencias.length > 0
                      ? doc.fields.referencias.map(r => r.value).join(', ')
                      : 'No mencionadas'}
                  </div>
                  <div>
                    <span className="text-slate-500">Entidades:</span>{' '}
                    {doc.fields.entidadRelacionada.length > 0
                      ? doc.fields.entidadRelacionada.join(', ')
                      : 'Ninguna mencionada'}
                  </div>
                </div>
              </div>
            </div>

            {/* Evidences & Traceability */}
            <div className="border-t border-slate-200 pt-4 space-y-3 text-xs">
              <div>
                <h3 className="font-semibold text-[#0B1330] mb-1.5">Evidencias que respaldan los campos</h3>
                {doc.evidences.length === 0 ? (
                  <p className="text-slate-500">Sin evidencias registradas.</p>
                ) : (
                  <ul className="space-y-1 text-slate-700">
                    {doc.evidences.slice(0, 6).map((ev, i) => (
                      <li key={i}>
                        <strong className="text-[#0B1330]">{ev.field}</strong>{' '}
                        <span className="text-slate-500">
                          (Página {ev.page}{ev.section ? `, ${ev.section}` : ''}):
                        </span>{' '}
                        &ldquo;{ev.excerpt}&rdquo;
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="text-slate-600 flex flex-wrap gap-x-4 gap-y-1 pt-1">
                <span>
                  Método: <strong className="text-slate-800">{doc.extractionMethod}</strong>
                </span>
                <span>
                  Respaldo Gemini:{' '}
                  <strong className="text-slate-800">
                    {doc.geminiTrace.used ? `Sí (${doc.geminiTrace.reason})` : 'No requerido'}
                  </strong>
                </span>
                <span>
                  Correcciones manuales:{' '}
                  <strong className="text-slate-800 tabular-nums">{doc.manualCorrections.length}</strong>
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Action Bar */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-[#F5F7FC]/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isReprocessing || !doc.originalFile}
              onClick={() => onReprocess(doc.id)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isReprocessing ? 'animate-spin' : ''}`} aria-hidden="true" />
              Reprocesar documento
            </button>

            <button
              type="button"
              onClick={() => onMarkForReview(buildUpdatedRecord('REVISION_INDIVIDUAL'))}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100 transition-colors whitespace-nowrap shrink-0"
            >
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              Marcar para revisión
            </button>

            <button
              type="button"
              onClick={() => onReject(buildUpdatedRecord('RECHAZADO'))}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 transition-colors whitespace-nowrap shrink-0"
            >
              <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
              Rechazar documento
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onSaveChanges(buildUpdatedRecord())}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0B1330] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              Guardar correcciones
            </button>

            <button
              type="button"
              disabled={!structuredDescription.trim()}
              onClick={() => onApprove(buildUpdatedRecord('APROBADO'))}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              Aprobar documento
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

import React from 'react';
import { Loader2 } from 'lucide-react';
import { DocumentBatchStats } from '../../services/documentTypes';

interface DocumentProcessingProps {
  stats: DocumentBatchStats;
  isReading: boolean;
  activeStageLabel: string;
}

export const DocumentProcessing: React.FC<DocumentProcessingProps> = ({
  stats,
  isReading,
  activeStageLabel
}) => {
  const completedCount =
    stats.procesadosCorrectamente +
    stats.requierenRevision +
    stats.conErrores +
    stats.aprobados +
    stats.clasificados +
    stats.rechazados;

  const progressPct =
    stats.total > 0 ? Math.min(100, Math.round((completedCount / stats.total) * 100)) : 0;

  return (
    <section
      aria-labelledby="doc-processing-heading"
      className="bg-white rounded-xl border border-slate-200 p-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
        <div>
          <h2 id="doc-processing-heading" className="text-base font-semibold text-[#0B1330]">
            2. Procesamiento documental
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            {isReading
              ? activeStageLabel || 'Extrayendo texto y estructurando expedientes...'
              : stats.total === 0
              ? 'Carga documentos en la sección superior para iniciar la lectura.'
              : stats.pendientes > 0
              ? `${stats.pendientes} ${stats.pendientes === 1 ? 'documento pendiente' : 'documentos pendientes'} por leer.`
              : 'Lectura finalizada. Revisa y aprueba los documentos antes de enviarlos al clasificador.'}
          </p>
        </div>

        <div className="flex items-center gap-2 text-sm font-semibold text-[#0B1330] tabular-nums shrink-0">
          {isReading && <Loader2 className="w-4 h-4 text-[#2F6BFF] animate-spin" aria-hidden="true" />}
          <span>{progressPct}%</span>
          <span className="text-slate-400 font-normal">
            ({completedCount}/{stats.total})
          </span>
        </div>
      </div>

      {/* Progress Bar */}
      <div
        role="progressbar"
        aria-valuenow={progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden mb-5"
      >
        <div
          className="h-full bg-[#2F6BFF] transition-all duration-300 ease-out rounded-full"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* 5 Tabular Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="rounded-lg border border-slate-200 bg-[#F5F7FC]/60 px-4 py-3">
          <div className="text-xs text-slate-600">Procesados</div>
          <div className="text-xl font-bold text-[#0B1330] tabular-nums mt-0.5">
            {completedCount}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-[#F5F7FC]/60 px-4 py-3">
          <div className="text-xs text-slate-600">Pendientes</div>
          <div className="text-xl font-bold text-slate-700 tabular-nums mt-0.5">
            {stats.pendientes + stats.procesando}
          </div>
        </div>

        <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-4 py-3">
          <div className="text-xs text-emerald-800">Procesados correctamente</div>
          <div className="text-xl font-bold text-emerald-700 tabular-nums mt-0.5">
            {stats.procesadosCorrectamente + stats.aprobados + stats.clasificados}
          </div>
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-4 py-3">
          <div className="text-xs text-amber-800">Requieren revisión</div>
          <div className="text-xl font-bold text-amber-700 tabular-nums mt-0.5">
            {stats.requierenRevision}
          </div>
        </div>

        <div className="rounded-lg border border-red-200 bg-red-50/60 px-4 py-3">
          <div className="text-xs text-red-800">Con errores</div>
          <div className="text-xl font-bold text-red-700 tabular-nums mt-0.5">
            {stats.conErrores}
          </div>
        </div>
      </div>
    </section>
  );
};

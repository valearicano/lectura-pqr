import React, { useRef, useState } from 'react';
import {
  FileUp,
  FolderOpen,
  Play,
  Trash2,
  AlertCircle,
  FileText
} from 'lucide-react';
import { isSupportedDocumentFile } from '../../services/documentParser';

interface DocumentUploadProps {
  totalQueued: number;
  pendingCount: number;
  isReading: boolean;
  onFilesAdded: (files: File[]) => void;
  onStartReading: () => void;
  onClearAll: () => void;
}

export const DocumentUpload: React.FC<DocumentUploadProps> = ({
  totalQueued,
  pendingCount,
  isReading,
  onFilesAdded,
  onStartReading,
  onClearAll
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const [rejectedNames, setRejectedNames] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const handleIncomingFiles = (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;

    const valid: File[] = [];
    const rejected: string[] = [];
    for (const f of arr) {
      if (isSupportedDocumentFile(f)) {
        valid.push(f);
      } else {
        rejected.push(f.name);
      }
    }

    setRejectedNames(rejected);
    if (valid.length > 0) {
      onFilesAdded(valid);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (isReading) return;
    if (e.dataTransfer?.files?.length) {
      handleIncomingFiles(e.dataTransfer.files);
    }
  };

  return (
    <section
      aria-labelledby="doc-upload-heading"
      className="bg-white rounded-xl border border-slate-200 p-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div>
          <h2 id="doc-upload-heading" className="text-base font-semibold text-[#0B1330]">
            1. Carga de documentos
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Admite PDF (digital o escaneado), JPG, JPEG, PNG, DOCX y correos EML/MSG con lectura automática de adjuntos.
          </p>
        </div>
        {totalQueued > 0 && (
          <div className="flex items-center gap-3 shrink-0">
            <span className="text-sm text-slate-600 tabular-nums">
              <strong className="font-semibold text-[#0B1330]">{totalQueued}</strong>{' '}
              {totalQueued === 1 ? 'documento cargado' : 'documentos cargados'}
            </span>
            <button
              type="button"
              onClick={onClearAll}
              disabled={isReading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 rounded-lg border border-slate-200 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              Limpiar lista
            </button>
          </div>
        )}
      </div>

      {/* Drop Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isReading) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed p-6 sm:p-8 text-center transition-colors ${
          isDragging
            ? 'border-[#2F6BFF] bg-[#2F6BFF]/5'
            : 'border-slate-300 bg-[#F5F7FC]/60 hover:border-slate-400'
        }`}
      >
        <div className="mx-auto w-11 h-11 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-[#2F6BFF] mb-3">
          <FileUp className="w-5 h-5" aria-hidden="true" />
        </div>
        <p className="text-sm font-medium text-[#0B1330]">
          Arrastra y suelta documentos PQRS aquí
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Formatos permitidos: PDF, JPG, JPEG, PNG, DOCX, EML, MSG · Selección múltiple o carpeta completa
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.jpg,.jpeg,.png,.docx,.eml,.msg,application/pdf,image/jpeg,image/png,application/vnd.openxmlformats-officedocument.wordprocessingml.document,message/rfc822,application/vnd.ms-outlook"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleIncomingFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            // @ts-expect-error webkitdirectory is supported by Chromium/Firefox/Safari desktop browsers
            webkitdirectory=""
            directory=""
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleIncomingFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            disabled={isReading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[#0B1330] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <FileText className="w-4 h-4 text-[#2F6BFF]" aria-hidden="true" />
            Seleccionar archivos
          </button>

          <button
            type="button"
            disabled={isReading}
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-4 h-4 text-slate-600" aria-hidden="true" />
            Seleccionar carpeta
          </button>

          <button
            type="button"
            disabled={isReading || pendingCount === 0}
            onClick={onStartReading}
            className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-[#2F6BFF] rounded-lg hover:bg-[#1E56E8] transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            {isReading
              ? 'Leyendo documentos...'
              : pendingCount > 0
              ? `Iniciar lectura (${pendingCount})`
              : 'Iniciar lectura'}
          </button>
        </div>
      </div>

      {rejectedNames.length > 0 && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900"
        >
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-medium">
              Se omitieron {rejectedNames.length}{' '}
              {rejectedNames.length === 1 ? 'archivo no compatible' : 'archivos no compatibles'} (solo PDF, JPG, JPEG, PNG, DOCX, EML o MSG):
            </p>
            <p className="text-amber-800 mt-0.5 truncate max-w-2xl">
              {rejectedNames.slice(0, 5).join(', ')}
              {rejectedNames.length > 5 ? ` y ${rejectedNames.length - 5} más` : ''}
            </p>
          </div>
        </div>
      )}
    </section>
  );
};

import React, { useState } from 'react';
import {
  Download,
  FileImage,
  FileText,
  FileSpreadsheet,
  Presentation,
  FileCode2,
  Lock,
  LockOpen,
  Save,
  Sun,
  Moon,
  ChevronDown,
  Menu,
  Upload,
  X,
  LayoutGrid,
  Users,
} from 'lucide-react';
import { TEMPLATE_CATALOG } from '../utils/templates';

export type ExportFormat = 'png' | 'pdf' | 'docx' | 'pptx' | 'md';

interface TopBarProps {
  title: string;
  roomId: string;
  peerCount: number;
  wsConnected: boolean;
  e2eeEnabled: boolean;
  darkMode: boolean;
  canPresent: boolean;
  exportingFormat: ExportFormat | null;
  remainingSessionText?: string | null;
  sessionUrgency?: 'normal' | 'warning' | 'critical';
  onChangeTitle: (nextTitle: string) => void;
  onOpenTemplates: () => void;
  onOpenCollaboration: () => void;
  onOpenEncryption: () => void;
  onStartPresentation: () => void;
  onToggleTheme: () => void;
  onSaveLocal: () => void;
  onTriggerImportLocal: () => void;
  onExport: (format: ExportFormat) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  title,
  roomId,
  peerCount,
  wsConnected,
  e2eeEnabled,
  darkMode,
  canPresent,
  exportingFormat,
  remainingSessionText,
  sessionUrgency = 'normal',
  onChangeTitle,
  onOpenTemplates,
  onOpenCollaboration,
  onOpenEncryption,
  onStartPresentation,
  onToggleTheme,
  onSaveLocal,
  onTriggerImportLocal,
  onExport,
}) => {
  const [exportOpen, setExportOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const exportOptions: {
    id: ExportFormat;
    label: string;
    desc: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'png',
      label: 'Gambar PNG',
      desc: 'Kanvas resolusi tinggi (2x)',
      icon: <FileImage className="w-4 h-4 text-blue-600" />,
    },
    {
      id: 'pdf',
      label: 'Dokumen PDF',
      desc: 'Peta visual + ringkasan & tabel',
      icon: <FileText className="w-4 h-4 text-red-600" />,
    },
    {
      id: 'docx',
      label: 'Word (.docx)',
      desc: 'Hierarki ide, format teks & tabel',
      icon: <FileSpreadsheet className="w-4 h-4 text-indigo-600" />,
    },
    {
      id: 'pptx',
      label: 'PowerPoint (.pptx)',
      desc: 'Slide presentasi siap tayang',
      icon: <Presentation className="w-4 h-4 text-amber-600" />,
    },
    {
      id: 'md',
      label: 'Markdown (.md)',
      desc: 'Struktur teks & tabel GFM',
      icon: <FileCode2 className="w-4 h-4 text-emerald-600" />,
    },
  ];

  return (
    <header className="fixed top-0 inset-x-0 h-14 z-40 px-3 sm:px-5 flex items-center justify-between gap-3 md:gap-6">
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 pointer-events-none"
      />
      {/* Zone 1: Brand Wordmark + Project Title */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 md:flex-initial">
        <span className="text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          NalarCanvas
        </span>
        <span className="text-slate-300 dark:text-slate-700 select-none shrink-0">/</span>
        <input
          type="text"
          value={title}
          onChange={(e) => onChangeTitle(e.target.value)}
          aria-label="Judul Proyek"
          className="text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-500 focus:bg-white dark:focus:bg-slate-950 rounded-md px-2 h-8 leading-normal focus:outline-none w-full max-w-[140px] sm:max-w-[190px] lg:max-w-[220px] min-w-0 truncate"
        />
      </div>

      {/* Zone 2: Concise Navigation Links (tablet/laptop/desktop single-line) */}
      <nav className="hidden md:flex items-center gap-4 lg:gap-6 text-sm font-medium text-slate-600 dark:text-slate-300 shrink-0">
        <button
          type="button"
          onClick={onOpenTemplates}
          className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 py-1"
        >
          Template
        </button>
        <button
          type="button"
          onClick={onOpenCollaboration}
          title="Kolaborasi Real-Time & Batas Masa Hidup Room"
          className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 py-1 inline-flex items-center gap-1.5"
        >
          <span>Kolaborasi</span>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            · {wsConnected ? `${peerCount} aktif` : 'offline'}
            {wsConnected && remainingSessionText && (
              <span
                className={
                  sessionUrgency === 'critical'
                    ? ' text-red-600 dark:text-red-400 font-semibold'
                    : sessionUrgency === 'warning'
                    ? ' text-amber-600 dark:text-amber-400 font-semibold'
                    : ''
                }
              >
                {' '}
                · {remainingSessionText}
              </span>
            )}
            <span className="hidden xl:inline"> ({roomId})</span>
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenEncryption}
          className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 py-1 inline-flex items-center gap-1.5"
        >
          {e2eeEnabled ? (
            <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <LockOpen className="w-3.5 h-3.5 text-amber-600" />
          )}
          <span>{e2eeEnabled ? 'Enkripsi E2EE' : 'Tanpa Enkripsi'}</span>
        </button>
      </nav>

      {/* Zone 3: Mobile Menu + Theme + Primary Export CTA */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
        {/* Mobile navigation menu trigger */}
        <div className="md:hidden relative">
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen((v) => !v);
              setExportOpen(false);
            }}
            aria-label="Menu Workspace"
            aria-expanded={mobileMenuOpen}
            className="w-10 h-10 rounded-lg flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>

          {mobileMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setMobileMenuOpen(false)}
              />
              <div className="fixed top-14 right-3 left-3 sm:left-auto sm:w-72 mt-1.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl p-2 z-50 flex flex-col gap-1 max-h-[calc(100dvh-5rem)] overflow-y-auto">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenTemplates();
                  }}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
                >
                  <span className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 leading-tight">
                    <LayoutGrid className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Template Percabangan</span>
                  </span>
                  <span className="inline-flex items-center justify-end text-right shrink-0 leading-tight text-[11px] text-slate-400">
                    {TEMPLATE_CATALOG.length} pola
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenCollaboration();
                  }}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
                >
                  <span className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 leading-tight whitespace-nowrap">
                    <Users className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>Kolaborasi Real-Time</span>
                  </span>
                  <span className="inline-flex flex-col items-end justify-center text-right leading-tight gap-0.5 shrink-0 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    <span>{wsConnected ? `${peerCount} aktif` : 'offline'}</span>
                    {wsConnected && remainingSessionText && (
                      <span
                        className={
                          sessionUrgency === 'critical'
                            ? 'text-[10px] text-red-600 dark:text-red-400 font-semibold'
                            : sessionUrgency === 'warning'
                            ? 'text-[10px] text-amber-600 dark:text-amber-400 font-semibold'
                            : 'text-[10px] text-slate-400 dark:text-slate-500'
                        }
                      >
                        {remainingSessionText}
                      </span>
                    )}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenEncryption();
                  }}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
                >
                  <span className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 leading-tight">
                    {e2eeEnabled ? (
                      <Lock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <LockOpen className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                    <span>Keamanan E2EE</span>
                  </span>
                  <span
                    className={`inline-flex items-center justify-end text-right shrink-0 leading-tight text-[11px] font-medium ${
                      e2eeEnabled
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600'
                    }`}
                  >
                    {e2eeEnabled ? 'Aktif' : 'Nonaktif'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onStartPresentation();
                  }}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
                >
                  <span className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 leading-tight">
                    <Presentation className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Mode Presentasi</span>
                  </span>
                  <span className="inline-flex items-center justify-end text-right shrink-0 leading-tight text-[11px] text-slate-400">
                    {canPresent ? 'Fokus berurutan' : 'Kosong'}
                  </span>
                </button>

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onSaveLocal();
                  }}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
                >
                  <span className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 leading-tight">
                    <Save className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Simpan Lokal (.json)</span>
                  </span>
                  <span className="inline-flex items-center justify-end text-right shrink-0 leading-tight text-[11px] text-slate-400">
                    Cadangan
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onTriggerImportLocal();
                  }}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
                >
                  <span className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 leading-tight">
                    <Upload className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Impor Lokal (.json)</span>
                  </span>
                  <span className="inline-flex items-center justify-end text-right shrink-0 leading-tight text-[11px] text-slate-400">
                    Pulihkan
                  </span>
                </button>
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={onStartPresentation}
          title="Mode Presentasi (P) — Sembunyikan semua toolbar & fokus node berurutan"
          className={`hidden md:inline-flex h-9 px-3 rounded-lg border text-xs font-semibold transition-colors items-center gap-1.5 whitespace-nowrap shrink-0 ${
            canPresent
              ? 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700'
              : 'border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500'
          }`}
        >
          <Presentation className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span>Presentasi</span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={darkMode ? 'Mode Terang' : 'Mode Gelap'}
          aria-label="Ganti Tema"
          className="w-10 h-10 md:w-9 md:h-9 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setExportOpen((v) => !v);
              setMobileMenuOpen(false);
            }}
            className="h-10 md:h-9 px-2.5 sm:px-3.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {exportingFormat ? `${exportingFormat.toUpperCase()}...` : 'Simpan / Ekspor'}
            </span>
            <ChevronDown className="w-3.5 h-3.5 opacity-80" />
          </button>

          {exportOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setExportOpen(false)}
              />
              <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-24px)] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl py-1.5 z-50">
                <div className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                  Sesi Proyek Lokal (.json)
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onSaveLocal();
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-start gap-3"
                >
                  <div className="mt-0.5 shrink-0">
                    <Save className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Simpan Lokal (.json)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Unduh state kanvas utuh (Ctrl+S)
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onTriggerImportLocal();
                  }}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-start gap-3"
                >
                  <div className="mt-0.5 shrink-0">
                    <Upload className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Impor Proyek (.json)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Pulihkan kanvas dari file cadangan
                    </div>
                  </div>
                </button>

                <div className="my-1.5 border-t border-slate-100 dark:border-slate-800" />

                <div className="px-3.5 pt-1 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                  Ekspor Dokumen
                </div>
                {exportOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setExportOpen(false);
                      onExport(opt.id);
                    }}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors flex items-start gap-3"
                  >
                    <div className="mt-0.5 shrink-0">{opt.icon}</div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {opt.label}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {opt.desc}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
};


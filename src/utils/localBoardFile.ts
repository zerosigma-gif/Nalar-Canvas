import { BoardDocument } from '../types/canvas';
import { sanitizeBoardDocument, trySanitizeBoardDocument } from './boardSanitize';

export const MIN_SUPPORTED_SCHEMA_VERSION = 0;
export const LOCAL_BOARD_SCHEMA_VERSION = 4;
export const MAX_LOCAL_BOARD_FILE_BYTES = 8 * 1024 * 1024; // 8 MB local file guard
export const MAX_WS_SAFE_BOARD_BYTES = 2_800_000; // Leave headroom under 3 MB WebSocket limit

export interface LocalBoardBackupEnvelope {
  app: 'NalarCanvas';
  schemaVersion: number;
  savedAt: string;
  board: BoardDocument;
}

export interface SerializedLocalBoardResult {
  json: string;
  filename: string;
  byteLength: number;
  savedAt: string;
  board: BoardDocument;
}

export type SchemaVersionValidationResult =
  | {
      valid: true;
      version: number;
      needsMigration: boolean;
    }
  | {
      valid: false;
      error: string;
    };

export interface BoardMigrationOutput {
  board: Record<string, unknown>;
  migratedFrom: number | null;
  appliedSteps: string[];
}

export type LocalBoardImportResult =
  | {
      ok: true;
      board: BoardDocument;
      savedAt: string | null;
      schemaVersion: number;
      migratedFrom: number | null;
      appliedMigrations: string[];
      byteLength: number;
    }
  | {
      ok: false;
      error: string;
    };

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Validasi versi skema file JSON impor.
 * - Mendukung skema v0 (file JSON mentah / tanpa schemaVersion) hingga LOCAL_BOARD_SCHEMA_VERSION.
 * - Menolak nilai versi non-integer, negatif, atau versi masa depan yang lebih tinggi dari versi aplikasi.
 */
export function validateLocalBoardSchemaVersion(
  rawRoot: Record<string, unknown>
): SchemaVersionValidationResult {
  const hasEnvelopeBoard = 'board' in rawRoot;
  const rawVersion =
    rawRoot.schemaVersion !== undefined
      ? rawRoot.schemaVersion
      : rawRoot.version !== undefined
      ? rawRoot.version
      : undefined;

  if (rawVersion === undefined || rawVersion === null) {
    // Envelope NalarCanvas tanpa angka versi eksplisit dianggap v1; dokumen polos tanpa wrapper dianggap v0
    const inferredVersion =
      hasEnvelopeBoard && rawRoot.app === 'NalarCanvas' ? 1 : 0;
    return {
      valid: true,
      version: inferredVersion,
      needsMigration: inferredVersion < LOCAL_BOARD_SCHEMA_VERSION,
    };
  }

  let parsedVersion: number;
  if (typeof rawVersion === 'number') {
    parsedVersion = rawVersion;
  } else if (typeof rawVersion === 'string' && /^\d+$/.test(rawVersion.trim())) {
    parsedVersion = Number(rawVersion.trim());
  } else {
    return {
      valid: false,
      error: 'Nilai schemaVersion pada file JSON tidak valid (harus berupa angka bulat).',
    };
  }

  if (!Number.isInteger(parsedVersion) || parsedVersion < MIN_SUPPORTED_SCHEMA_VERSION) {
    return {
      valid: false,
      error: `Versi skema file (${String(rawVersion)}) tidak dikenali atau tidak valid.`,
    };
  }

  if (parsedVersion > LOCAL_BOARD_SCHEMA_VERSION) {
    return {
      valid: false,
      error: `Versi skema file (v${parsedVersion}) lebih baru daripada versi aplikasi saat ini (maksimal v${LOCAL_BOARD_SCHEMA_VERSION}). Perbarui aplikasi untuk membuka file ini.`,
    };
  }

  return {
    valid: true,
    version: parsedVersion,
    needsMigration: parsedVersion < LOCAL_BOARD_SCHEMA_VERSION,
  };
}

/**
 * Migrasi v0 -> v1:
 * Menyelaraskan struktur kanvas warisan / mentah (misal alias template, cards/items, connections/links,
 * edge from/to, node label/content) ke bentuk standar v1.
 */
function migrateV0ToV1(rawBoard: Record<string, unknown>): Record<string, unknown> {
  const rawNodes = Array.isArray(rawBoard.nodes)
    ? rawBoard.nodes
    : Array.isArray(rawBoard.cards)
    ? rawBoard.cards
    : Array.isArray(rawBoard.items)
    ? rawBoard.items
    : [];

  const rawEdges = Array.isArray(rawBoard.edges)
    ? rawBoard.edges
    : Array.isArray(rawBoard.connections)
    ? rawBoard.connections
    : Array.isArray(rawBoard.links)
    ? rawBoard.links
    : [];

  const nodes = rawNodes.map((item, idx) => {
    if (!isPlainRecord(item)) return item;
    const title =
      typeof item.title === 'string'
        ? item.title
        : typeof item.label === 'string'
        ? item.label
        : '';
    const body =
      typeof item.body === 'string'
        ? item.body
        : typeof item.content === 'string'
        ? item.content
        : typeof item.text === 'string'
        ? item.text
        : typeof item.description === 'string'
        ? item.description
        : '';

    return {
      ...item,
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `node-${idx + 1}`,
      title,
      body,
      symbols: Array.isArray(item.symbols) ? item.symbols : [],
    };
  });

  const edges = rawEdges.map((item, idx) => {
    if (!isPlainRecord(item)) return item;
    const sourceId =
      typeof item.sourceId === 'string'
        ? item.sourceId
        : typeof item.from === 'string'
        ? item.from
        : typeof item.source === 'string'
        ? item.source
        : '';
    const targetId =
      typeof item.targetId === 'string'
        ? item.targetId
        : typeof item.to === 'string'
        ? item.to
        : typeof item.target === 'string'
        ? item.target
        : '';

    return {
      ...item,
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `edge-${idx + 1}`,
      sourceId,
      targetId,
      style: typeof item.style === 'string' ? item.style : 'bezier',
    };
  });

  return {
    ...rawBoard,
    title:
      typeof rawBoard.title === 'string'
        ? rawBoard.title
        : typeof rawBoard.name === 'string'
        ? rawBoard.name
        : 'Kanvas Dipulihkan',
    templateId:
      typeof rawBoard.templateId === 'string'
        ? rawBoard.templateId
        : typeof rawBoard.template === 'string'
        ? rawBoard.template
        : 'mind-mapping',
    nodes,
    edges,
  };
}

/**
 * Migrasi v1 -> v2:
 * Melengkapi properti opsional node/edge pada skema v1 (kind, width, collapsed, style.align,
 * warna default, serta style konektor) agar 100% kompatibel dengan skema v2 saat ini.
 */
function migrateV1ToV2(rawBoard: Record<string, unknown>): Record<string, unknown> {
  const rawNodes = Array.isArray(rawBoard.nodes) ? rawBoard.nodes : [];
  const rawEdges = Array.isArray(rawBoard.edges) ? rawBoard.edges : [];

  const nodes = rawNodes.map((item, idx) => {
    if (!isPlainRecord(item)) return item;
    const style = isPlainRecord(item.style)
      ? { align: 'left', ...item.style }
      : {
          fontFamily: 'Plus Jakarta Sans',
          fontSize: 15,
          bold: false,
          italic: false,
          underline: false,
          color: '#0F172A',
          align: 'left',
        };

    return {
      ...item,
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `node-${idx + 1}`,
      kind: typeof item.kind === 'string' ? item.kind : 'topic',
      width: typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : 248,
      symbols: Array.isArray(item.symbols) ? item.symbols : [],
      collapsed: typeof item.collapsed === 'boolean' ? item.collapsed : false,
      surfaceColor: typeof item.surfaceColor === 'string' ? item.surfaceColor : '#FFFFFF',
      accentColor: typeof item.accentColor === 'string' ? item.accentColor : '#2563EB',
      style,
    };
  });

  const edges = rawEdges.map((item, idx) => {
    if (!isPlainRecord(item)) return item;
    return {
      ...item,
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `edge-${idx + 1}`,
      style: typeof item.style === 'string' ? item.style : 'bezier',
    };
  });

  return {
    ...rawBoard,
    nodes,
    edges,
  };
}

function migrateV2ToV3(rawBoard: Record<string, unknown>): Record<string, unknown> {
  const rawFrames = Array.isArray(rawBoard.frames) ? rawBoard.frames : [];
  return {
    ...rawBoard,
    frames: rawFrames,
  };
}

function migrateV3ToV4(rawBoard: Record<string, unknown>): Record<string, unknown> {
  const rawNodes = Array.isArray(rawBoard.nodes) ? rawBoard.nodes : [];
  const nodes = rawNodes.map((item) => {
    if (!isPlainRecord(item)) return item;
    return {
      ...item,
      tags: Array.isArray(item.tags) ? item.tags : [],
      customAttributes: Array.isArray(item.customAttributes) ? item.customAttributes : [],
    };
  });
  return {
    ...rawBoard,
    nodes,
  };
}

type BoardSchemaMigrationStep = (board: Record<string, unknown>) => Record<string, unknown>;

const BOARD_SCHEMA_MIGRATIONS: Record<number, BoardSchemaMigrationStep> = {
  0: migrateV0ToV1,
  1: migrateV1ToV2,
  2: migrateV2ToV3,
  3: migrateV3ToV4,
};

/**
 * Menjalankan skrip migrasi berurutan dari versi lama menuju LOCAL_BOARD_SCHEMA_VERSION.
 */
export function migrateBoardSchema(
  rawBoard: unknown,
  fromVersion: number
): BoardMigrationOutput | null {
  if (!isPlainRecord(rawBoard)) return null;

  let working: Record<string, unknown> = { ...rawBoard };
  let cursorVersion = fromVersion;
  const appliedSteps: string[] = [];

  while (cursorVersion < LOCAL_BOARD_SCHEMA_VERSION) {
    const step = BOARD_SCHEMA_MIGRATIONS[cursorVersion];
    if (!step) {
      return null;
    }
    working = step(working);
    appliedSteps.push(`v${cursorVersion}->v${cursorVersion + 1}`);
    cursorVersion += 1;
  }

  return {
    board: working,
    migratedFrom: appliedSteps.length > 0 ? fromVersion : null,
    appliedSteps,
  };
}

export function sanitizeLocalBackupFilename(title: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s-_]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 60) || 'nalarcanvas-board';

  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');

  return `${slug}-${yyyy}${mm}${dd}-${hh}${min}.nalar.json`;
}

function escapeJsonForSafeDownload(jsonText: string): string {
  return jsonText
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function serializeBoardToLocalJson(board: BoardDocument): SerializedLocalBoardResult {
  const sanitizedBoard = sanitizeBoardDocument(
    {
      id: board.id,
      title: board.title,
      templateId: board.templateId,
      nodes: board.nodes,
      edges: board.edges,
      frames: board.frames ?? [],
      updatedAt: board.updatedAt || Date.now(),
    },
    board.id
  );

  const savedAt = new Date().toISOString();
  const envelope: LocalBoardBackupEnvelope = {
    app: 'NalarCanvas',
    schemaVersion: LOCAL_BOARD_SCHEMA_VERSION,
    savedAt,
    board: sanitizedBoard,
  };

  const json = escapeJsonForSafeDownload(JSON.stringify(envelope, null, 2));
  const byteLength = new TextEncoder().encode(json).byteLength;
  const filename = sanitizeLocalBackupFilename(sanitizedBoard.title);

  return {
    json,
    filename,
    byteLength,
    savedAt,
    board: sanitizedBoard,
  };
}

export function saveBoardLocal(board: BoardDocument): SerializedLocalBoardResult {
  const result = serializeBoardToLocalJson(board);
  const blob = new Blob([result.json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = result.filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return result;
}

export function parseLocalBoardJson(
  rawText: string,
  targetRoomId: string
): LocalBoardImportResult {
  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (byteLength === 0) {
    return { ok: false, error: 'File JSON kosong dan tidak berisi data kanvas.' };
  }
  if (byteLength > MAX_LOCAL_BOARD_FILE_BYTES) {
    return {
      ok: false,
      error: 'Ukuran file melebihi batas maksimum 8 MB untuk impor lokal.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      error: 'Format file bukan JSON yang valid atau file mengalami kerusakan.',
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      ok: false,
      error: 'Struktur akar file JSON tidak valid untuk proyek NalarCanvas.',
    };
  }

  if (parsed.encrypted === true && typeof parsed.ciphertext === 'string') {
    return {
      ok: false,
      error:
        'File ini merupakan payload terenkripsi, bukan berkas proyek Save Lokal (.json) yang dapat langsung dipulihkan.',
    };
  }

  if ('board' in parsed && parsed.app !== undefined && parsed.app !== 'NalarCanvas') {
    return {
      ok: false,
      error: 'File JSON ini bukan berkas cadangan proyek NalarCanvas.',
    };
  }

  const versionCheck = validateLocalBoardSchemaVersion(parsed);
  if (!versionCheck.valid) {
    return { ok: false, error: versionCheck.error };
  }

  const savedAt =
    typeof parsed.savedAt === 'string' && parsed.savedAt.trim()
      ? parsed.savedAt.trim()
      : null;

  const rawBoardCandidate = 'board' in parsed ? parsed.board : parsed;
  const migrated = migrateBoardSchema(rawBoardCandidate, versionCheck.version);
  if (!migrated) {
    return {
      ok: false,
      error: `Gagal memigrasi struktur kanvas dari skema v${versionCheck.version}.`,
    };
  }

  const sanitized = trySanitizeBoardDocument(migrated.board, targetRoomId);
  if (!sanitized) {
    return {
      ok: false,
      error:
        'Struktur kanvas di dalam file tidak lengkap atau tidak valid (nodes/edges/templateId bermasalah).',
    };
  }

  // Bind imported board to the active room session and refresh timestamp
  const restoredBoard: BoardDocument = {
    ...sanitized,
    id: targetRoomId,
    updatedAt: Date.now(),
  };

  return {
    ok: true,
    board: restoredBoard,
    savedAt,
    schemaVersion: LOCAL_BOARD_SCHEMA_VERSION,
    migratedFrom: migrated.migratedFrom,
    appliedMigrations: migrated.appliedSteps,
    byteLength,
  };
}

export async function readAndParseLocalBoardFile(
  file: File,
  targetRoomId: string
): Promise<LocalBoardImportResult> {
  const lowerName = file.name.toLowerCase();
  const isJsonMime =
    file.type === '' ||
    file.type === 'application/json' ||
    file.type === 'text/json' ||
    file.type === 'text/plain';

  if (!lowerName.endsWith('.json') && !isJsonMime) {
    return {
      ok: false,
      error: 'Pilih berkas cadangan proyek berekstensi .json.',
    };
  }

  if (file.size === 0) {
    return { ok: false, error: 'File yang dipilih kosong.' };
  }

  if (file.size > MAX_LOCAL_BOARD_FILE_BYTES) {
    return {
      ok: false,
      error: 'Ukuran file melebihi batas maksimum 8 MB untuk impor lokal.',
    };
  }

  try {
    const text = await file.text();
    const parsed = parseLocalBoardJson(text, targetRoomId);
    if (!parsed.ok) {
      return parsed;
    }

    // Pastikan hasil akhir setelah migrasi selalu memenuhi skema versi aplikasi terkini
    if (parsed.schemaVersion !== LOCAL_BOARD_SCHEMA_VERSION) {
      return {
        ok: false,
        error: 'Versi skema kanvas hasil migrasi tidak sesuai dengan versi aplikasi saat ini.',
      };
    }

    return parsed;
  } catch {
    return {
      ok: false,
      error: 'Gagal membaca isi file dari perangkat Anda.',
    };
  }
}

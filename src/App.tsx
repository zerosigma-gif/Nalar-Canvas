/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BottomControlBar } from './components/BottomControlBar';
import { CanvasMinimap } from './components/CanvasMinimap';
import { CanvasWorkspace } from './components/CanvasWorkspace';
import { CollaborationModal } from './components/CollaborationModal';
import { CollaboratorInviteLogin } from './components/CollaboratorInviteLogin';
import { EncryptionModal } from './components/EncryptionModal';
import { FloatingToolbar } from './components/FloatingToolbar';
import { MediaModal } from './components/MediaModal';
import { NodeFormattingBar } from './components/NodeFormattingBar';
import { PresentationHud } from './components/PresentationHud';
import { TemplateModal } from './components/TemplateModal';
import { ExportFormat, TopBar } from './components/TopBar';
import { Clock3, AlertTriangle, PlusCircle, RefreshCw, Save, Upload, X } from 'lucide-react';
import {
  BoardDocument,
  CanvasEdge,
  CanvasFrame,
  CanvasNode,
  CollaboratorPresence,
  ConnectorStyle,
  DEFAULT_ROOM_LIFETIME_MINUTES,
  EncryptedEnvelope,
  InteractionTool,
  MediaAttachment,
  NodeTextTarget,
  ROOM_LIFETIME_OPTIONS,
  RoomLifetimeInfo,
  RoomLifetimeMinutes,
  TemplateId,
} from './types/canvas';
import { sanitizeBoardDocument } from './utils/boardSanitize';
import {
  decryptPayload,
  deriveAccessVerifierFromPassphrase,
  deriveSessionFromRawKey,
  encryptPayload,
  generateRoomKeyBase64,
} from './utils/crypto';
import {
  exportAsDocx,
  exportAsMarkdown,
  exportAsPdf,
  exportAsPng,
  exportAsPptx,
} from './utils/exports';
import {
  MAX_WS_SAFE_BOARD_BYTES,
  readAndParseLocalBoardFile,
  saveBoardLocal,
} from './utils/localBoardFile';
import {
  buildFromScratchBoard,
  buildTemplateBoard,
  createBlankFrame,
  createBlankNode,
  createDefaultTable,
  formatStamp,
  FRAME_COLOR_PRESETS,
} from './utils/templates';
import {
  alignTextNodeInFrame,
  clampTextNodeWidthWithSiblings,
  computeFitBoundsForNodes,
  doRectsOverlap,
  findEnclosingFrame,
  FRAME_NODE_GAP,
  getGroupedNodesInFrame,
  getVisibleFrames,
  isNodeInsideFrame,
  resolveNonOverlappingNodeAgainstTexts,
  resolveNonOverlappingTextSlotInFrame,
} from './utils/frameGrouping';
import {
  buildPresentationOrder,
  estimateNodeHeight,
  organizeBoardByTemplate,
} from './utils/layout';
import { ActiveTextSelection } from './utils/richText';
import { computeTimeframeGrid } from './utils/timeframe';

const ROOM_ID_ALPHANUM =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const OWNER_TOKEN_STORAGE_PREFIX = 'nalarcanvas:owner:';
const inMemoryOwnerTokens = new Map<string, string>();

function reconcileFrameTextNodesPure(
  prevFrame: CanvasFrame,
  targetFrame: CanvasFrame,
  nodes: CanvasNode[],
  nextExpanded: CanvasFrame[]
): { nodes: CanvasNode[]; frameHeight: number } {
  const isOwnedByTargetFrame = (n: CanvasNode, checkFrame: CanvasFrame): boolean => {
    if (!isNodeInsideFrame(n, checkFrame)) return false;
    const directOwner = findEnclosingFrame(n, nextExpanded);
    if (
      directOwner &&
      directOwner.id !== targetFrame.id &&
      directOwner.width * directOwner.height < targetFrame.width * targetFrame.height
    ) {
      return false;
    }
    return true;
  };

  const placedSiblings: CanvasNode[] = nodes.filter(
    (n) =>
      n.kind !== 'text' &&
      (isOwnedByTargetFrame(n, targetFrame) || isOwnedByTargetFrame(n, prevFrame))
  );
  const textNodes = nodes
    .filter((n) => n.kind === 'text' && isOwnedByTargetFrame(n, prevFrame))
    .sort((a, b) => a.y - b.y || a.x - b.x);

  if (textNodes.length === 0) {
    return { nodes, frameHeight: targetFrame.height };
  }

  let workingFrame = { ...targetFrame };
  const updatedMap = new Map<string, CanvasNode>();

  for (const tn of textNodes) {
    const aligned = alignTextNodeInFrame(tn, workingFrame, { prevFrame });
    const slot = resolveNonOverlappingTextSlotInFrame({
      node: { ...tn, x: aligned.x, y: aligned.y, width: aligned.width },
      desiredX: aligned.x,
      desiredY: aligned.y,
      frame: workingFrame,
      siblingNodes: placedSiblings,
      allowFrameExpand: true,
    });
    if (slot.expandedFrameHeight) {
      workingFrame = {
        ...workingFrame,
        height: Math.max(workingFrame.height, slot.expandedFrameHeight),
      };
    }
    const updatedNode: CanvasNode = {
      ...tn,
      x: slot.x,
      y: slot.y,
      width: slot.width,
    };
    updatedMap.set(tn.id, updatedNode);
    placedSiblings.push(updatedNode);
  }

  return {
    nodes: nodes.map((n) => updatedMap.get(n.id) ?? n),
    frameHeight: workingFrame.height,
  };
}

function appendRegularNodeSafely(
  prev: BoardDocument,
  draftNode: CanvasNode
): { nodes: CanvasNode[]; frames: CanvasFrame[] | undefined } {
  const activeExpanded = getVisibleFrames(prev.frames ?? []).filter((f) => !f.collapsed);
  const allTextNodes = prev.nodes.filter((n) => n.kind === 'text');
  if (allTextNodes.length === 0) {
    return { nodes: [...prev.nodes, draftNode], frames: prev.frames };
  }

  const hit = findEnclosingFrame(draftNode, activeExpanded);
  const frameSiblings = hit ? getGroupedNodesInFrame(hit, prev.nodes) : [];
  const slot = resolveNonOverlappingNodeAgainstTexts({
    node: draftNode,
    desiredX: draftNode.x,
    desiredY: draftNode.y,
    frame: hit,
    allTextNodes,
    frameSiblings,
  });

  if (slot.resolved) {
    const placed = { ...draftNode, x: slot.x, y: slot.y };
    return { nodes: [...prev.nodes, placed], frames: prev.frames };
  }

  if (hit) {
    const combinedNodes = [...prev.nodes, draftNode];
    const reconciled = reconcileFrameTextNodesPure(hit, hit, combinedNodes, activeExpanded);
    const nextFrames =
      reconciled.frameHeight > hit.height
        ? (prev.frames ?? []).map((f) =>
            f.id === hit.id ? { ...f, height: reconciled.frameHeight } : f
          )
        : prev.frames;
    return { nodes: reconciled.nodes, frames: nextFrames };
  }

  const myH = estimateNodeHeight(draftNode);
  const touching = allTextNodes.filter((t) =>
    doRectsOverlap(
      { x: draftNode.x, y: draftNode.y, width: draftNode.width || 248, height: myH },
      { x: t.x, y: t.y, width: t.width || 240, height: estimateNodeHeight(t) }
    )
  );
  const safeY =
    touching.length > 0
      ? Math.round(
          Math.max(...touching.map((t) => t.y + estimateNodeHeight(t))) + FRAME_NODE_GAP
        )
      : draftNode.y;
  const placed = { ...draftNode, y: safeY };
  return { nodes: [...prev.nodes, placed], frames: prev.frames };
}

function generateRandomRoomId(): string {
  const chars: string[] = [];
  const buf = new Uint8Array(32);
  while (chars.length < 16) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && chars.length < 16; i++) {
      const byte = buf[i];
      if (byte < 248) {
        chars.push(ROOM_ID_ALPHANUM[byte % ROOM_ID_ALPHANUM.length]);
      }
    }
  }
  return `ruang-${chars.join('')}`;
}

function getStoredOwnerToken(targetRoomId: string): string | null {
  const mem = inMemoryOwnerTokens.get(targetRoomId);
  if (mem) return mem;
  try {
    const stored = window.sessionStorage.getItem(`${OWNER_TOKEN_STORAGE_PREFIX}${targetRoomId}`);
    if (stored) {
      inMemoryOwnerTokens.set(targetRoomId, stored);
      return stored;
    }
    return null;
  } catch {
    return null;
  }
}

function createAndStoreOwnerToken(targetRoomId: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const token = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  inMemoryOwnerTokens.set(targetRoomId, token);
  try {
    window.sessionStorage.setItem(`${OWNER_TOKEN_STORAGE_PREFIX}${targetRoomId}`, token);
  } catch {
    // Fallback remains active in inMemoryOwnerTokens when sessionStorage is restricted (e.g., mobile private mode/webview)
  }
  return token;
}

function getInitialRoomId(): string {
  const params = new URLSearchParams(window.location.search);
  const existing = params.get('room');
  if (existing && existing.trim()) return existing.trim();
  const generated = generateRandomRoomId();
  createAndStoreOwnerToken(generated);
  params.set('room', generated);
  const nextUrl = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);
  return generated;
}

function getHashKey(): string | null {
  const hash = window.location.hash;
  if (!hash) return null;
  const match = hash.match(/k=([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

function setHashKey(keyBase64: string | null): void {
  const url = new URL(window.location.href);
  url.hash = keyBase64 ? `k=${keyBase64}` : '';
  window.history.replaceState(null, '', url.toString());
}

function isInvitePasswordMode(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.get('invite') === '1' && !getHashKey();
}

function normalizeRoomLifetime(raw: RoomLifetimeInfo): RoomLifetimeInfo {
  const clientNow = Date.now();
  const serverNow =
    typeof raw.serverNow === 'number' && Number.isFinite(raw.serverNow)
      ? raw.serverNow
      : clientNow;
  const remainingMs = Math.max(0, raw.expiresAt - serverNow);
  const clockOffsetMs = serverNow - clientNow;
  return {
    lifetimeMinutes: raw.lifetimeMinutes,
    createdAt: raw.createdAt - clockOffsetMs,
    expiresAt: clientNow + remainingMs,
  };
}

const DEFAULT_USER_COLORS = ['#2563EB', '#059669', '#D97706', '#7C3AED', '#0891B2'];

export default function App() {
  const [darkMode, setDarkMode] = useState(false);
  const [roomId, setRoomId] = useState<string>(() => getInitialRoomId());
  const roomIdRef = useRef(roomId);
  roomIdRef.current = roomId;
  const [clientId, setClientId] = useState<string>(() => `user-${crypto.randomUUID().slice(0, 8)}`);
  const clientIdRef = useRef(clientId);
  clientIdRef.current = clientId;
  const [isOwner, setIsOwner] = useState<boolean>(
    () => !isInvitePasswordMode() && Boolean(getStoredOwnerToken(roomId))
  );
  const isOwnerRef = useRef(isOwner);
  isOwnerRef.current = isOwner;
  const [userName, setUserName] = useState<string>(() => `Kreator-${Math.floor(100 + Math.random() * 900)}`);
  const [userColor, setUserColor] = useState<string>(
    () => DEFAULT_USER_COLORS[Math.floor(Math.random() * DEFAULT_USER_COLORS.length)]
  );

  // Board & History (starts on empty From Scratch canvas)
  const [board, setBoard] = useState<BoardDocument>(() => buildFromScratchBoard(roomId));
  const [past, setPast] = useState<BoardDocument[]>([]);
  const [future, setFuture] = useState<BoardDocument[]>([]);

  // Viewport
  const [pan, setPan] = useState<{ x: number; y: number }>(() => ({
    x: typeof window !== 'undefined' ? window.innerWidth / 2 : 700,
    y: typeof window !== 'undefined' ? window.innerHeight / 2 : 420,
  }));
  const [zoom, setZoom] = useState(1);

  // Tools & Selection
  const [tool, setTool] = useState<InteractionTool>('select');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [activeTextTarget, setActiveTextTarget] = useState<NodeTextTarget>('title');
  const [activeTextSelection, setActiveTextSelection] =
    useState<ActiveTextSelection | null>(null);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [autoOrganize, setAutoOrganize] = useState<boolean>(false);
  const [autoEditNodeId, setAutoEditNodeId] = useState<string | null>(null);
  const autoOrganizeRef = useRef(autoOrganize);
  autoOrganizeRef.current = autoOrganize;
  const edgeColorHistoryTimerRef = useRef<number | null>(null);
  const frameEditHistoryTimerRef = useRef<number | null>(null);
  const autoResizeOrganizeTimerRef = useRef<number | null>(null);
  const frameDragOriginBoardRef = useRef<BoardDocument | null>(null);
  const nodeResizeOriginBoardRef = useRef<BoardDocument | null>(null);

  // Modals
  const [showTemplates, setShowTemplates] = useState(false);
  const [showCollab, setShowCollab] = useState(false);
  const [showEncryption, setShowEncryption] = useState(false);
  const [mediaModalNodeId, setMediaModalNodeId] = useState<string | null>(null);
  const [pendingMediaNewNode, setPendingMediaNewNode] = useState(false);

  // Presentation Mode
  const [isPresenting, setIsPresenting] = useState(false);
  const [presentationAutoPlay, setPresentationAutoPlay] = useState(false);
  const prePresentViewportRef = useRef<{ pan: { x: number; y: number }; zoom: number } | null>(null);

  // Export, Local Save/Import & Toast Feedback
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingImportBackup, setPendingImportBackup] = useState<{
    board: BoardDocument;
    filename: string;
    savedAt: string | null;
    migratedFrom: number | null;
    byteLength: number;
  } | null>(null);

  // E2EE & Server-Authoritative Auth State
  const [e2eeEnabled, setE2eeEnabled] = useState(true);
  const [roomKeyBase64, setRoomKeyBase64] = useState<string | null>(null);
  const [cryptoKey, setCryptoKey] = useState<CryptoKey | null>(null);
  const [keyFingerprint, setKeyFingerprint] = useState<string | null>(null);
  const [pendingEncryptedEnvelope, setPendingEncryptedEnvelope] =
    useState<EncryptedEnvelope | null>(null);
  const [isLockedNeedsPassphrase, setIsLockedNeedsPassphrase] = useState<boolean>(() =>
    isInvitePasswordMode()
  );
  const [authReady, setAuthReady] = useState<boolean>(() => isInvitePasswordMode());
  const [decryptError, setDecryptError] = useState<string | null>(null);
  const [cooldownLockedUntil, setCooldownLockedUntil] = useState<number>(0);
  const [failedAuthAttempts, setFailedAuthAttempts] = useState<number>(0);
  const [inviteRoomNotFound, setInviteRoomNotFound] = useState<boolean>(false);
  const [inviteMetaFingerprint, setInviteMetaFingerprint] = useState<string | null>(null);
  const [inviteMetaPeerCount, setInviteMetaPeerCount] = useState<number>(0);
  const isLockedRef = useRef(isLockedNeedsPassphrase);
  isLockedRef.current = isLockedNeedsPassphrase;
  const accessVerifierRef = useRef<string | null>(null);
  const passwordProtectedRef = useRef<boolean>(false);
  const pendingJoinResolverRef = useRef<((ok: boolean) => void) | null>(null);
  const pendingLifetimeResolverRef = useRef<
    ((res: { ok: boolean; message: string }) => void) | null
  >(null);

  // WebSocket Real-time State
  const [wsConnected, setWsConnected] = useState(false);
  const [peers, setPeers] = useState<CollaboratorPresence[]>([]);
  const [roomLifetime, setRoomLifetime] = useState<RoomLifetimeInfo | null>(null);
  const preferredLifetimeRef = useRef<RoomLifetimeMinutes>(DEFAULT_ROOM_LIFETIME_MINUTES);
  const [remainingSessionSeconds, setRemainingSessionSeconds] = useState<number | null>(null);
  const [sessionWarningBanner, setSessionWarningBanner] = useState<{
    remainingMinutes: number;
    expiresAt: number;
  } | null>(null);
  const [expiredRoomNotice, setExpiredRoomNotice] = useState<{
    roomId: string;
    lifetimeMinutes: RoomLifetimeMinutes;
    expiredAt: number;
    reason: string;
  } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const cursorThrottleRef = useRef<number>(0);
  const roomExpiredStopReconnectRef = useRef<boolean>(false);

  // Refs for latest state inside socket callbacks
  const boardRef = useRef(board);
  boardRef.current = board;
  const cryptoKeyRef = useRef(cryptoKey);
  cryptoKeyRef.current = cryptoKey;
  const e2eeEnabledRef = useRef(e2eeEnabled);
  e2eeEnabledRef.current = e2eeEnabled;
  const userNameRef = useRef(userName);
  userNameRef.current = userName;
  const userColorRef = useRef(userColor);
  userColorRef.current = userColor;

  const showToast = useCallback((msg: string, durationMs = 2800) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, durationMs);
  }, []);

  useEffect(() => {
    if (!roomLifetime || expiredRoomNotice) {
      setRemainingSessionSeconds(null);
      return;
    }
    const computeRemainingSec = () =>
      Math.ceil(Math.max(0, roomLifetime.expiresAt - Date.now()) / 1000);

    const syncNow = () => {
      const nextSec = computeRemainingSec();
      setRemainingSessionSeconds((prev) => (prev === nextSec ? prev : nextSec));
    };

    syncNow();
    const timer = window.setInterval(syncNow, 200);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [expiredRoomNotice, roomLifetime]);

  // Sync dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  // Initialize E2EE Key & Access Verifier from URL hash or generate fresh key
  useEffect(() => {
    let cancelled = false;
    async function initKey() {
      const existingHash = getHashKey();
      if (existingHash) {
        try {
          const session = await deriveSessionFromRawKey(existingHash, roomId);
          let hasOwner = Boolean(getStoredOwnerToken(roomId));
          if (!hasOwner && !isInvitePasswordMode()) {
            try {
              const resp = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`);
              if (resp.ok) {
                const info = await resp.json();
                if (info && info.exists === false) {
                  createAndStoreOwnerToken(roomId);
                  hasOwner = true;
                }
              }
            } catch {
              // Offline fallback: server decides ownership on room:init
            }
          }
          if (!cancelled) {
            setRoomKeyBase64(existingHash);
            setCryptoKey(session.key);
            cryptoKeyRef.current = session.key;
            accessVerifierRef.current = session.accessVerifier;
            passwordProtectedRef.current = false;
            setKeyFingerprint(session.keyFingerprint);
            setE2eeEnabled(true);
            e2eeEnabledRef.current = true;
            setIsOwner(hasOwner);
            isOwnerRef.current = hasOwner;
            setAuthReady(true);
          }
          return;
        } catch {
          // Fall through to generate a valid key if hash invalid
        }
      }
      if (isInvitePasswordMode()) {
        if (!cancelled) {
          accessVerifierRef.current = null;
          setIsOwner(false);
          isOwnerRef.current = false;
          setAuthReady(true);
        }
        return;
      }

      const hasStoredOwner = Boolean(getStoredOwnerToken(roomId));
      if (!hasStoredOwner) {
        // Check whether this room already exists on the server before assuming new-room ownership
        try {
          const resp = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`);
          if (resp.ok) {
            const info = await resp.json();
            if (info?.exists) {
              if (!cancelled) {
                accessVerifierRef.current = null;
                setIsOwner(false);
                isOwnerRef.current = false;
                setIsLockedNeedsPassphrase(true);
                setInviteMetaFingerprint(null);
                setInviteMetaPeerCount(Number(info.peers) || 0);
                setAuthReady(true);
              }
              return;
            }
          }
        } catch {
          // Fall through if offline; server remains authoritative on room:init
        }
        createAndStoreOwnerToken(roomId);
      }

      const freshB64 = generateRoomKeyBase64();
      const session = await deriveSessionFromRawKey(freshB64, roomId);
      if (!cancelled) {
        setRoomKeyBase64(freshB64);
        setCryptoKey(session.key);
        cryptoKeyRef.current = session.key;
        accessVerifierRef.current = session.accessVerifier;
        passwordProtectedRef.current = false;
        setKeyFingerprint(session.keyFingerprint);
        setHashKey(freshB64);
        setE2eeEnabled(true);
        e2eeEnabledRef.current = true;
        const ownerActive = Boolean(getStoredOwnerToken(roomId));
        setIsOwner(ownerActive);
        isOwnerRef.current = ownerActive;
        setAuthReady(true);
      }
    }
    initKey();
    return () => {
      cancelled = true;
    };
    // Run once on initial boot; room switches explicitly manage keys & verifiers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Broadcast board state (encrypted or plain) over WebSocket
  const transmitBoardSync = useCallback(async (targetBoard: BoardDocument) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    if (e2eeEnabledRef.current && cryptoKeyRef.current) {
      const envelope = await encryptPayload(
        cryptoKeyRef.current,
        targetBoard,
        roomIdRef.current
      );
      ws.send(
        JSON.stringify({
          type: 'board:sync',
          encrypted: true,
          encryptedEnvelope: envelope,
        })
      );
    } else {
      ws.send(
        JSON.stringify({
          type: 'board:sync',
          encrypted: false,
          plainBoard: targetBoard,
        })
      );
    }
  }, []);

  const scheduleBoardSync = useCallback(
    (nextBoard: BoardDocument) => {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
      }
      syncTimerRef.current = window.setTimeout(() => {
        transmitBoardSync(nextBoard);
      }, 90);
    },
    [transmitBoardSync]
  );

  // Try decrypting incoming envelope with current key & sanitize resulting BoardDocument
  const applyIncomingEnvelope = useCallback(
    async (envelope: EncryptedEnvelope, targetRoomId = roomIdRef.current) => {
      const key = cryptoKeyRef.current;
      if (!key) {
        setPendingEncryptedEnvelope(envelope);
        setIsLockedNeedsPassphrase(true);
        return;
      }
      try {
        const decrypted = await decryptPayload<unknown>(key, envelope, targetRoomId);
        const sanitized = sanitizeBoardDocument(decrypted, targetRoomId);
        setBoard(sanitized);
        setPendingEncryptedEnvelope(null);
        setIsLockedNeedsPassphrase(false);
        setDecryptError(null);
      } catch {
        // Key mismatch — likely room uses a custom passphrase
        setPendingEncryptedEnvelope(envelope);
        setIsLockedNeedsPassphrase(true);
        setDecryptError(null);
      }
    },
    []
  );

  // Real WebSocket Connection Lifecycle with Server-First Auth & Auto-Reconnect
  useEffect(() => {
    if (!authReady) return;

    let unmounted = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let reconnectDelay = 1800;
    roomExpiredStopReconnectRef.current = false;

    function connect() {
      if (unmounted || roomExpiredStopReconnectRef.current) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      let ws: WebSocket;
      try {
        ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      } catch {
        reconnectTimer = window.setTimeout(connect, reconnectDelay);
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmounted) {
          ws.close();
          return;
        }
        reconnectDelay = 1800;
        setWsConnected(true);
        if (ws.readyState === WebSocket.OPEN) {
          const verifier = !isLockedRef.current ? accessVerifierRef.current : null;
          ws.send(
            JSON.stringify({
              type: 'room:join',
              roomId,
              clientId: clientIdRef.current,
              ownerToken: getStoredOwnerToken(roomId),
              name: userNameRef.current,
              color: userColorRef.current,
              accessVerifier: verifier,
              isInvite: isLockedRef.current || isInvitePasswordMode(),
              passwordProtected: passwordProtectedRef.current,
              lifetimeMinutes: isOwnerRef.current ? preferredLifetimeRef.current : undefined,
              authAttempt: false,
            })
          );
        }
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'room:ping' }));
          }
        }, 20000);
      };

      ws.onerror = () => {
        // Handled gracefully by onclose reconnect cycle
      };

      ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'room:init') {
            setInviteRoomNotFound(false);
            setCooldownLockedUntil(0);
            setFailedAuthAttempts(0);
            if (typeof msg.clientId === 'string' && msg.clientId) {
              clientIdRef.current = msg.clientId;
              setClientId(msg.clientId);
            }
            const nextIsOwner = msg.isOwner === true;
            isOwnerRef.current = nextIsOwner;
            setIsOwner(nextIsOwner);

            if (Array.isArray(msg.peers)) {
              setPeers(msg.peers);
            }
            if (msg.lifetime) {
              const normalized = normalizeRoomLifetime(msg.lifetime);
              preferredLifetimeRef.current = normalized.lifetimeMinutes;
              setRoomLifetime(normalized);
              setSessionWarningBanner(null);
            }
            if (msg.encrypted && msg.encryptedEnvelope) {
              setE2eeEnabled(true);
              e2eeEnabledRef.current = true;
              await applyIncomingEnvelope(msg.encryptedEnvelope, roomId);
            } else if (!msg.encrypted && msg.plainBoard) {
              setE2eeEnabled(false);
              e2eeEnabledRef.current = false;
              setIsLockedNeedsPassphrase(false);
              setDecryptError(null);
              setBoard(sanitizeBoardDocument(msg.plainBoard, roomId));
            } else {
              setIsLockedNeedsPassphrase(false);
              setDecryptError(null);
              await transmitBoardSync(boardRef.current);
            }
            if (pendingJoinResolverRef.current) {
              const resolve = pendingJoinResolverRef.current;
              pendingJoinResolverRef.current = null;
              resolve(true);
            }
          } else if (msg.type === 'room:auth-required') {
            setIsLockedNeedsPassphrase(true);
            setInviteRoomNotFound(false);
            setInviteMetaFingerprint(msg.keyFingerprint ?? null);
            setInviteMetaPeerCount(Number(msg.peers) || 0);
            if (msg.lifetime) {
              setRoomLifetime(normalizeRoomLifetime(msg.lifetime));
            }
            if (msg.lockedUntil && Number(msg.lockedUntil) > Date.now()) {
              setCooldownLockedUntil(Number(msg.lockedUntil));
              setFailedAuthAttempts(Number(msg.attempts) || 0);
            }
            if (getHashKey()) {
              setHashKey(null);
            }
            if (pendingJoinResolverRef.current) {
              const resolve = pendingJoinResolverRef.current;
              pendingJoinResolverRef.current = null;
              resolve(false);
            }
          } else if (msg.type === 'room:auth-failed') {
            setIsLockedNeedsPassphrase(true);
            setInviteRoomNotFound(false);
            setDecryptError(
              msg.error || 'Kata sandi proyek tidak cocok. Periksa kembali kata sandi Anda.'
            );
            if (msg.lockedUntil) {
              setCooldownLockedUntil(Number(msg.lockedUntil));
            }
            if (typeof msg.attempts === 'number') {
              setFailedAuthAttempts(msg.attempts);
            }
            if (pendingJoinResolverRef.current) {
              const resolve = pendingJoinResolverRef.current;
              pendingJoinResolverRef.current = null;
              resolve(false);
            }
          } else if (msg.type === 'room:not-found') {
            setIsLockedNeedsPassphrase(true);
            setInviteRoomNotFound(true);
            setDecryptError(
              msg.error || 'Room kolaborasi tidak ditemukan atau masa sesi telah berakhir.'
            );
            if (pendingJoinResolverRef.current) {
              const resolve = pendingJoinResolverRef.current;
              pendingJoinResolverRef.current = null;
              resolve(false);
            }
          } else if (msg.type === 'room:error') {
            if (msg.error) {
              showToast(msg.error, 4000);
            }
            if (pendingJoinResolverRef.current) {
              const resolve = pendingJoinResolverRef.current;
              pendingJoinResolverRef.current = null;
              resolve(false);
            }
            if (pendingLifetimeResolverRef.current) {
              const resolve = pendingLifetimeResolverRef.current;
              pendingLifetimeResolverRef.current = null;
              resolve({
                ok: false,
                message:
                  msg.error ||
                  'Gagal memperbarui batas waktu ruang dari server.',
              });
            }
          } else if (msg.type === 'room:access-updated') {
            showToast(
              `Pengaturan kata sandi akses diperbarui oleh ${msg.updatedBy || 'Admin Ruang'}.`,
              3500
            );
          } else if (msg.type === 'room:lifetime-updated') {
            if (msg.lifetime) {
              const normalized = normalizeRoomLifetime(msg.lifetime);
              preferredLifetimeRef.current = normalized.lifetimeMinutes;
              setRoomLifetime(normalized);
              setSessionWarningBanner(null);
              const optLabel =
                ROOM_LIFETIME_OPTIONS.find((o) => o.value === normalized.lifetimeMinutes)
                  ?.label ?? `${normalized.lifetimeMinutes} menit`;
              const endClock = new Date(normalized.expiresAt).toLocaleTimeString('id-ID', {
                hour: '2-digit',
                minute: '2-digit',
              });
              const statusText = `Batas waktu diatur ke ${optLabel} (berakhir pukul ${endClock}).`;
              if (pendingLifetimeResolverRef.current) {
                const resolve = pendingLifetimeResolverRef.current;
                pendingLifetimeResolverRef.current = null;
                resolve({ ok: true, message: statusText });
              }
              showToast(
                `Batas masa hidup room diatur ke ${optLabel} oleh ${msg.updatedBy || 'Admin Ruang'} (berakhir pukul ${endClock}).`,
                4200
              );
            }
          } else if (msg.type === 'room:warning') {
            const rem = Number(msg.remainingMinutes) || 1;
            const serverNow =
              typeof msg.serverNow === 'number' && Number.isFinite(msg.serverNow)
                ? msg.serverNow
                : Date.now();
            const remainingMs =
              typeof msg.expiresAt === 'number' && Number.isFinite(msg.expiresAt)
                ? Math.max(0, msg.expiresAt - serverNow)
                : rem * 60_000;
            setSessionWarningBanner({
              remainingMinutes: rem,
              expiresAt: Date.now() + remainingMs,
            });
            showToast(
              `Peringatan: Room akan ditutup paksa & dihapus dalam ${rem} menit!`,
              5000
            );
          } else if (msg.type === 'room:expired') {
            roomExpiredStopReconnectRef.current = true;
            setWsConnected(false);
            setPeers([]);
            setRoomLifetime(null);
            setSessionWarningBanner(null);
            setShowCollab(false);
            setExpiredRoomNotice({
              roomId: msg.roomId || roomId,
              lifetimeMinutes: msg.lifetimeMinutes || 120,
              expiredAt: msg.expiredAt || Date.now(),
              reason:
                msg.reason ||
                'Batas masa hidup pemakaian room kolaborasi telah habis.',
            });
            showToast(
              'Waktu pemakaian room habis. Koneksi WebSocket diputus & room dihapus.',
              5000
            );
          } else if (msg.type === 'board:updated') {
            if (msg.senderId === clientIdRef.current) return;
            if (msg.encrypted && msg.encryptedEnvelope) {
              setE2eeEnabled(true);
              e2eeEnabledRef.current = true;
              await applyIncomingEnvelope(msg.encryptedEnvelope, roomId);
            } else if (!msg.encrypted && msg.plainBoard) {
              if (e2eeEnabledRef.current) {
                showToast(
                  'Pembaruan tidak terenkripsi ditolak karena ruang ini berada dalam mode E2EE aktif.'
                );
                return;
              }
              setBoard(sanitizeBoardDocument(msg.plainBoard, roomId));
            }
          } else if (msg.type === 'presence:list') {
            if (Array.isArray(msg.peers)) {
              setPeers(msg.peers);
            }
          } else if (msg.type === 'cursor:moved') {
            setPeers((prev) =>
              prev.map((p) =>
                p.clientId === msg.clientId
                  ? {
                      ...p,
                      cursor: msg.cursor,
                      selectedNodeId: msg.selectedNodeId,
                      lastSeen: Date.now(),
                    }
                  : p
              )
            );
          }
        } catch (err) {
          console.error('WS parse error:', err);
        }
      };

      ws.onclose = (closeEvent) => {
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (unmounted) return;
        setWsConnected(false);
        if (pendingJoinResolverRef.current) {
          const resolve = pendingJoinResolverRef.current;
          pendingJoinResolverRef.current = null;
          resolve(false);
        }
        if (closeEvent.code === 4001 || roomExpiredStopReconnectRef.current) {
          roomExpiredStopReconnectRef.current = true;
          setPeers([]);
          setRoomLifetime(null);
          setSessionWarningBanner(null);
          setExpiredRoomNotice((prev) =>
            prev ?? {
              roomId,
              lifetimeMinutes: 120,
              expiredAt: Date.now(),
              reason: 'Batas masa hidup pemakaian room kolaborasi telah habis.',
            }
          );
          return;
        }
        reconnectTimer = window.setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(10000, Math.round(reconnectDelay * 1.5));
      };
    }

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      const current = wsRef.current;
      if (current && (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING)) {
        current.close();
      }
      wsRef.current = null;
    };
  }, [authReady, roomId, applyIncomingEnvelope, showToast, transmitBoardSync]);

  // Helper to commit board mutations with Undo/Redo & Real-time E2EE Sync
  const commitBoardChange = useCallback(
    (
      updater: (prev: BoardDocument) => BoardDocument,
      recordHistory = true,
      allowAutoOrganize = false
    ) => {
      setBoard((prev) => {
        let next = updater(prev);
        if (allowAutoOrganize && autoOrganizeRef.current) {
          next = organizeBoardByTemplate(next);
        }
        next.updatedAt = Date.now();
        if (recordHistory) {
          setPast((p) => [...p.slice(-39), prev]);
          setFuture([]);
        }
        scheduleBoardSync(next);
        return next;
      });
    },
    [scheduleBoardSync]
  );

  const handleUndo = useCallback(() => {
    setPast((p) => {
      if (p.length === 0) return p;
      const previous = p[p.length - 1];
      setFuture((f) => [boardRef.current, ...f]);
      setBoard(previous);
      scheduleBoardSync(previous);
      return p.slice(0, -1);
    });
  }, [scheduleBoardSync]);

  const handleRedo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setPast((p) => [...p, boardRef.current]);
      setBoard(next);
      scheduleBoardSync(next);
      return f.slice(1);
    });
  }, [scheduleBoardSync]);

  // Node CRUD handlers
  const getViewportCenterWorld = useCallback(() => {
    const w = window.innerWidth;
    const isMobile = w < 768;
    const h = Math.max(200, window.innerHeight - 56 - (isMobile ? 68 : 72));
    return {
      x: Math.round((w / 2 - pan.x) / zoom - 124),
      y: Math.round((h / 2 - pan.y) / zoom - 48),
    };
  }, [pan.x, pan.y, zoom]);

  const getDefaultEdgeStyle = useCallback((tpl: TemplateId): ConnectorStyle => {
    if (tpl === 'fishbone') return 'fishbone';
    if (tpl === 'tree') return 'orthogonal';
    if (tpl === 'star-bursting' || tpl === 'lotus-blossom' || tpl === 'timeframe') return 'straight';
    return 'bezier';
  }, []);

  const handleAddFloatingNode = useCallback(() => {
    const center = getViewportCenterWorld();
    const jitterX = Math.round((Math.random() - 0.5) * 80);
    const jitterY = Math.round((Math.random() - 0.5) * 60);
    const node = createBlankNode({
      x: center.x + jitterX,
      y: center.y + jitterY,
      title: 'Gagasan Baru',
    });
    commitBoardChange((prev) => {
      const safe = appendRegularNodeSafely(prev, node);
      return {
        ...prev,
        frames: safe.frames,
        nodes: safe.nodes,
      };
    });
    setSelectedNodeId(node.id);
    setTool('select');
  }, [commitBoardChange, getViewportCenterWorld]);

  const handleAddTextNode = useCallback(() => {
    const w = window.innerWidth;
    const isMobile = w < 768;
    const h = Math.max(200, window.innerHeight - 56 - (isMobile ? 68 : 72));
    const viewLeft = (0 - pan.x) / zoom;
    const viewRight = (w - pan.x) / zoom;
    const viewTop = (0 - pan.y) / zoom;
    const viewBottom = (h - pan.y) / zoom;
    const viewCenterX = (viewLeft + viewRight) / 2;
    const viewCenterY = (viewTop + viewBottom) / 2;

    const frames = boardRef.current.frames ?? [];
    const visibleExpandedFrames = getVisibleFrames(frames).filter((f) => !f.collapsed);

    let targetFrame: CanvasFrame | null = null;
    if (selectedFrameId) {
      targetFrame = visibleExpandedFrames.find((f) => f.id === selectedFrameId) ?? null;
    }
    if (!targetFrame && selectedNodeId) {
      const selNode = boardRef.current.nodes.find((n) => n.id === selectedNodeId);
      if (selNode) {
        targetFrame = findEnclosingFrame(selNode, visibleExpandedFrames);
      }
    }
    if (!targetFrame && visibleExpandedFrames.length > 0) {
      const containingCenter = visibleExpandedFrames
        .filter(
          (f) =>
            viewCenterX >= f.x &&
            viewCenterX <= f.x + f.width &&
            viewCenterY >= f.y &&
            viewCenterY <= f.y + f.height
        )
        .sort((a, b) => a.width * a.height - b.width * b.height);
      if (containingCenter.length > 0) {
        targetFrame = containingCenter[0];
      } else {
        const overlappingViewport = visibleExpandedFrames
          .filter(
            (f) =>
              f.x < viewRight &&
              f.x + f.width > viewLeft &&
              f.y < viewBottom &&
              f.y + f.height > viewTop
          )
          .sort((a, b) => a.width * a.height - b.width * b.height);
        if (overlappingViewport.length > 0) {
          targetFrame = overlappingViewport[0];
        }
      }
    }

    if (!targetFrame) {
      if (frames.length === 0) {
        showToast(
          'Fitur Input Teks tidak bisa diterapkan di luar frame. Buat frame terlebih dahulu (tekan F).',
          3600
        );
      } else if (
        selectedFrameId &&
        frames.some((f) => f.id === selectedFrameId && f.collapsed)
      ) {
        showToast(
          'Fitur Input Teks tidak bisa diterapkan pada frame yang terlipat. Bentangkan frame terlebih dahulu.',
          3600
        );
      } else if (visibleExpandedFrames.length === 0) {
        showToast(
          'Fitur Input Teks tidak bisa diterapkan di luar frame. Bentangkan frame yang terlipat terlebih dahulu.',
          3600
        );
      } else {
        showToast(
          'Fitur Input Teks tidak bisa diterapkan di luar frame. Pilih frame atau arahkan kanvas ke dalam isi frame.',
          3600
        );
      }
      return;
    }

    const grouped = getGroupedNodesInFrame(targetFrame, boardRef.current.nodes);
    const cardNodes = grouped
      .filter((n) => n.kind !== 'text')
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const existingTexts = grouped
      .filter((n) => n.kind === 'text')
      .sort((a, b) => a.y - b.y || a.x - b.x);

    const selectedAnchor =
      selectedNodeId ? grouped.find((n) => n.id === selectedNodeId) ?? null : null;
    const anchorNode = selectedAnchor ?? cardNodes[0] ?? existingTexts[0] ?? null;

    const baseStyle = {
      fontFamily: 'Plus Jakarta Sans' as const,
      fontSize: 15,
      bold: false,
      italic: false,
      underline: false,
      color: darkMode ? '#F8FAFC' : '#0F172A',
      align: 'left' as const,
    };

    const defaultWidth = anchorNode
      ? Math.max(120, Math.min(340, anchorNode.width || 248))
      : Math.max(120, Math.min(340, Math.round(targetFrame.width - 32)));
    const desiredX = anchorNode
      ? anchorNode.x
      : Math.round(targetFrame.x + 16);
    const desiredY = anchorNode
      ? Math.round(anchorNode.y + estimateNodeHeight(anchorNode) + 10)
      : Math.round(targetFrame.y + 48);

    const slot = resolveNonOverlappingTextSlotInFrame({
      node: {
        id: '__new_text__',
        kind: 'text',
        x: desiredX,
        y: desiredY,
        width: defaultWidth,
        title: '',
        body: '',
        style: baseStyle,
        symbols: [],
        tags: [],
        customAttributes: [],
        media: null,
        table: null,
        timestampStamp: null,
      },
      desiredX,
      desiredY,
      frame: targetFrame,
      siblingNodes: grouped,
      anchorNode,
      preferAlignToAnchor: Boolean(anchorNode),
      allowFrameExpand: true,
    });

    const node = createBlankNode({
      kind: 'text',
      x: slot.x,
      y: slot.y,
      width: slot.width,
      title: '',
      surfaceColor: 'transparent',
      style: baseStyle,
    });
    const targetFrameId = targetFrame.id;
    commitBoardChange((prev) => ({
      ...prev,
      frames: slot.expandedFrameHeight
        ? (prev.frames ?? []).map((f) =>
            f.id === targetFrameId
              ? { ...f, height: Math.max(f.height, slot.expandedFrameHeight!) }
              : f
          )
        : prev.frames,
      nodes: [...prev.nodes, node],
    }));
    setSelectedNodeId(node.id);
    setSelectedFrameId(null);
    setSelectedEdgeId(null);
    setAutoEditNodeId(node.id);
    setTool('select');
  }, [
    commitBoardChange,
    darkMode,
    pan.x,
    pan.y,
    selectedFrameId,
    selectedNodeId,
    showToast,
    zoom,
  ]);

  const handleSpawnChild = useCallback(
    (parentId: string) => {
      const parent = boardRef.current.nodes.find((n) => n.id === parentId);
      if (!parent) return;

      const existingSiblings = boardRef.current.nodes.filter((n) => n.parentId === parentId);
      const offsetIndex = existingSiblings.length;
      const activeTemplate = boardRef.current.templateId;

      let childX = parent.x + parent.width + 96;
      let childY = parent.y + (offsetIndex - 0.5) * 120;
      let childKind: CanvasNode['kind'] = 'topic';
      let childTitle = 'Sub-Ide';
      let childMeta: CanvasNode['meta'] = undefined;
      let edgeFromParent = true;

      if (activeTemplate === 'tree') {
        childX = parent.x + (offsetIndex - 0.5) * 260;
        childY = parent.y + 185;
      } else if (activeTemplate === 'fishbone') {
        const isHead =
          parent.kind === 'fishbone-head' || (!parent.parentId && parent.kind !== 'fishbone-cat');
        if (isHead) {
          const isTop = offsetIndex % 2 === 0;
          const pairIndex = Math.floor(offsetIndex / 2);
          childKind = 'fishbone-cat';
          childTitle = `Kategori ${offsetIndex + 1}`;
          childMeta = { ribDirection: isTop ? 'top' : 'bottom' };
          childX = parent.x - 420 - pairIndex * 360;
          childY = isTop ? parent.y - 250 : parent.y + 290;
          edgeFromParent = false;
        } else {
          const ribDir =
            parent.meta?.ribDirection ??
            (parent.y < 0 ? 'top' : 'bottom');
          childTitle = 'Akar Penyebab';
          childMeta = { ribDirection: ribDir };
          childX = parent.x - 260;
          if (parent.kind === 'fishbone-cat') {
            childY =
              ribDir === 'top'
                ? parent.y + 100 + offsetIndex * 92
                : parent.y - 100 - offsetIndex * 92;
          } else {
            childY = parent.y + offsetIndex * 92;
          }
        }
      } else if (parent.x < -80 && activeTemplate === 'mind-mapping') {
        // Branch left if parent is on left hemisphere
        childX = parent.x - 290;
      }

      const isTimeframe = activeTemplate === 'timeframe';
      const child = createBlankNode({
        kind: childKind,
        parentId: parent.id,
        x: Math.round(childX),
        y: Math.round(childY),
        title: childTitle,
        accentColor: parent.accentColor,
        timestampStamp: isTimeframe ? parent.timestampStamp ?? null : null,
        meta: childMeta,
      });

      const edge: CanvasEdge = {
        id: `edge-${parent.id}-${child.id}`,
        sourceId: edgeFromParent ? parent.id : child.id,
        targetId: edgeFromParent ? child.id : parent.id,
        color: parent.accentColor,
        style: getDefaultEdgeStyle(activeTemplate),
      };

      commitBoardChange(
        (prev) => {
          const baseNodes = prev.nodes.map((n) =>
            n.id === parent.id ? { ...n, collapsed: false } : n
          );
          const safe = appendRegularNodeSafely(
            { ...prev, nodes: baseNodes },
            child
          );
          const next = {
            ...prev,
            frames: safe.frames,
            nodes: safe.nodes,
            edges: [...prev.edges, edge],
          };
          return prev.templateId === 'timeframe'
            ? organizeBoardByTemplate(next, 'timeframe')
            : next;
        },
        true,
        true
      );
      setSelectedNodeId(child.id);
    },
    [commitBoardChange, getDefaultEdgeStyle]
  );

  const handleAddTableNode = useCallback(() => {
    const center = getViewportCenterWorld();
    const node = createBlankNode({
      kind: 'table',
      x: center.x - 50,
      y: center.y,
      width: 380,
      title: 'Tabel Data Terstruktur',
      accentColor: '#D97706',
      surfaceColor: '#FFFBEB',
      table: createDefaultTable(),
    });
    commitBoardChange((prev) => {
      const safe = appendRegularNodeSafely(prev, node);
      return {
        ...prev,
        frames: safe.frames,
        nodes: safe.nodes,
      };
    });
    setSelectedNodeId(node.id);
  }, [commitBoardChange, getViewportCenterWorld]);

  const handleAddStickyNote = useCallback(() => {
    const center = getViewportCenterWorld();
    const node = createBlankNode({
      kind: 'note',
      x: center.x,
      y: center.y,
      width: 240,
      title: 'Catatan Cepat',
      body: 'Tulis poin penting atau ringkasan rapat di sini.',
      surfaceColor: '#FFFBEB',
      accentColor: '#D97706',
      timestampStamp: formatStamp(new Date(), 'full'),
    });
    commitBoardChange((prev) => {
      const safe = appendRegularNodeSafely(prev, node);
      const next = {
        ...prev,
        frames: safe.frames,
        nodes: safe.nodes,
      };
      return prev.templateId === 'timeframe'
        ? organizeBoardByTemplate(next, 'timeframe')
        : next;
    });
    setSelectedNodeId(node.id);
  }, [commitBoardChange, getViewportCenterWorld]);

  const handleAddMediaNode = useCallback(() => {
    setPendingMediaNewNode(true);
    setMediaModalNodeId('__new__');
  }, []);

  const handleMoveNode = useCallback(
    (nodeId: string, x: number, y: number, commit = false) => {
      if (commit) {
        const target = boardRef.current.nodes.find((n) => n.id === nodeId);
        let finalX = x;
        let finalY = y;
        let finalWidth = target?.width;
        if (target?.kind === 'text') {
          const activeExpanded = getVisibleFrames(boardRef.current.frames ?? []).filter(
            (f) => !f.collapsed
          );
          const hit = findEnclosingFrame({ ...target, x, y }, activeExpanded);
          if (!hit) {
            showToast('Fitur Input Teks tidak bisa diterapkan di luar frame.', 3400);
            return;
          }
          const siblings = getGroupedNodesInFrame(hit, boardRef.current.nodes).filter(
            (n) => n.id !== target.id
          );
          const slot = resolveNonOverlappingTextSlotInFrame({
            node: target,
            desiredX: x,
            desiredY: y,
            frame: hit,
            siblingNodes: siblings,
            allowFrameExpand: false,
          });
          if (!slot.resolved) {
            showToast('Input Teks tidak boleh tumpang tindih dengan node lain.', 3400);
            return;
          }
          finalX = slot.x;
          finalY = slot.y;
          finalWidth = slot.width;
        } else if (target) {
          const activeExpanded = getVisibleFrames(boardRef.current.frames ?? []).filter(
            (f) => !f.collapsed
          );
          const hit = findEnclosingFrame({ ...target, x, y }, activeExpanded);
          const allTextNodes = boardRef.current.nodes.filter((n) => n.kind === 'text');
          if (allTextNodes.length > 0) {
            const frameSiblings = hit
              ? getGroupedNodesInFrame(hit, boardRef.current.nodes).filter(
                  (n) => n.id !== target.id
                )
              : [];
            const slot = resolveNonOverlappingNodeAgainstTexts({
              node: target,
              desiredX: x,
              desiredY: y,
              frame: hit,
              allTextNodes,
              frameSiblings,
            });
            if (!slot.resolved) {
              showToast('Posisi node dan Input Teks tidak boleh tumpang tindih.', 3400);
              return;
            }
            finalX = slot.x;
            finalY = slot.y;
          }
        }
        commitBoardChange(
          (prev) => ({
            ...prev,
            nodes: prev.nodes.map((n) =>
              n.id === nodeId
                ? {
                    ...n,
                    x: finalX,
                    y: finalY,
                    ...(finalWidth !== undefined ? { width: finalWidth } : {}),
                  }
                : n
            ),
          }),
          false
        );
      } else {
        setBoard((prev) => {
          const next = {
            ...prev,
            nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, x, y } : n)),
          };
          scheduleBoardSync(next);
          return next;
        });
      }
    },
    [commitBoardChange, scheduleBoardSync, showToast]
  );

  const handleResizeNode = useCallback(
    (nodeId: string, width: number, commit = false) => {
      const resolveWidth = (prev: BoardDocument): number => {
        const target = prev.nodes.find((n) => n.id === nodeId);
        if (!target) return width;
        const activeExpanded = getVisibleFrames(prev.frames ?? []).filter((f) => !f.collapsed);
        const enclosing = findEnclosingFrame(target, activeExpanded);
        if (target.kind === 'text') {
          if (!enclosing) return width;
          const siblings = getGroupedNodesInFrame(enclosing, prev.nodes).filter(
            (n) => n.id !== target.id
          );
          return clampTextNodeWidthWithSiblings(target, width, enclosing, siblings);
        }
        if (enclosing) {
          const textSiblings = getGroupedNodesInFrame(enclosing, prev.nodes).filter(
            (n) => n.kind === 'text' && n.id !== target.id
          );
          if (textSiblings.length > 0) {
            return Math.max(
              180,
              clampTextNodeWidthWithSiblings(target, width, enclosing, textSiblings)
            );
          }
        }
        return width;
      };

      if (!commit) {
        if (!nodeResizeOriginBoardRef.current) {
          nodeResizeOriginBoardRef.current = boardRef.current;
        }
        setBoard((prev) => {
          const nextWidth = resolveWidth(prev);
          const next: BoardDocument = {
            ...prev,
            nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, width: nextWidth } : n)),
            updatedAt: Date.now(),
          };
          scheduleBoardSync(next);
          return next;
        });
        return;
      }

      const originSnapshot = nodeResizeOriginBoardRef.current;
      nodeResizeOriginBoardRef.current = null;
      setBoard((prev) => {
        const nextWidth = resolveWidth(prev);
        let next: BoardDocument = {
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, width: nextWidth } : n)),
          updatedAt: Date.now(),
        };
        if (autoOrganizeRef.current) {
          next = organizeBoardByTemplate(next);
        }
        if (originSnapshot) {
          setPast((p) => [...p.slice(-39), originSnapshot]);
          setFuture([]);
        }
        scheduleBoardSync(next);
        return next;
      });
    },
    [scheduleBoardSync]
  );

  const handleUpdateNode = useCallback(
    (nodeId: string, patch: Partial<CanvasNode>) => {
      const isTimeframeAutoPlacement =
        boardRef.current.templateId === 'timeframe' &&
        (patch.timestampStamp !== undefined ||
          patch.width !== undefined ||
          patch.collapsed !== undefined);
      const shouldReorganize =
        patch.collapsed !== undefined ||
        patch.width !== undefined ||
        patch.table !== undefined ||
        patch.media !== undefined ||
        patch.timestampStamp !== undefined ||
        patch.symbols !== undefined ||
        patch.tags !== undefined ||
        patch.customAttributes !== undefined ||
        patch.style !== undefined;
      commitBoardChange(
        (prev) => {
          const activeExpanded = getVisibleFrames(prev.frames ?? []).filter((f) => !f.collapsed);
          let expandedFrameUpdate: { id: string; height: number } | null = null;
          let nextNodes = prev.nodes.map((n) => {
            if (n.id !== nodeId) return n;
            const merged: CanvasNode = { ...n, ...patch };
            if (merged.kind === 'text') {
              const enclosing =
                findEnclosingFrame(n, activeExpanded) ?? findEnclosingFrame(merged, activeExpanded);
              if (enclosing) {
                const alignmentChanged = Boolean(
                  patch.style?.align !== undefined && patch.style.align !== n.style.align
                );
                const aligned = alignTextNodeInFrame(merged, enclosing, { alignmentChanged });
                const siblings = getGroupedNodesInFrame(enclosing, prev.nodes).filter(
                  (s) => s.id !== merged.id
                );
                const slot = resolveNonOverlappingTextSlotInFrame({
                  node: {
                    ...merged,
                    x: aligned.x,
                    y: aligned.y,
                    width: aligned.width,
                  },
                  desiredX: aligned.x,
                  desiredY: aligned.y,
                  frame: enclosing,
                  siblingNodes: siblings,
                  allowFrameExpand: true,
                });
                if (slot.expandedFrameHeight) {
                  expandedFrameUpdate = {
                    id: enclosing.id,
                    height: Math.max(enclosing.height, slot.expandedFrameHeight),
                  };
                }
                return {
                  ...merged,
                  x: slot.x,
                  y: slot.y,
                  width: slot.width,
                };
              }
            }
            return merged;
          });
          let nextFrames = expandedFrameUpdate
            ? (prev.frames ?? []).map((f) =>
                f.id === expandedFrameUpdate!.id
                  ? { ...f, height: Math.max(f.height, expandedFrameUpdate!.height) }
                  : f
              )
            : prev.frames;

          // If a regular card inside an expanded frame changed size/content, reflow sibling Input Teks to prevent overlap
          const updatedTarget = nextNodes.find((n) => n.id === nodeId);
          if (updatedTarget && updatedTarget.kind !== 'text') {
            const origTarget = prev.nodes.find((n) => n.id === nodeId);
            const targetFrame =
              findEnclosingFrame(updatedTarget, activeExpanded) ??
              (origTarget ? findEnclosingFrame(origTarget, activeExpanded) : null);
            if (targetFrame) {
              const hasTexts = getGroupedNodesInFrame(targetFrame, nextNodes).some(
                (s) => s.kind === 'text'
              );
              if (hasTexts) {
                const reconciled = reconcileFrameTextNodesPure(
                  targetFrame,
                  targetFrame,
                  nextNodes,
                  activeExpanded
                );
                nextNodes = reconciled.nodes;
                if (reconciled.frameHeight > targetFrame.height) {
                  nextFrames = (nextFrames ?? []).map((f) =>
                    f.id === targetFrame.id ? { ...f, height: reconciled.frameHeight } : f
                  );
                }
              }
            }
          }
          let nextEdges = prev.edges;

          if (typeof patch.accentColor === 'string') {
            const nextAccent = patch.accentColor;
            const targetNode = prev.nodes.find((n) => n.id === nodeId);
            if (targetNode) {
              const prevAccent = (targetNode.accentColor || '#2563EB').toLowerCase();
              const childrenByParent = new Map<string, CanvasNode[]>();
              for (const candidate of prev.nodes) {
                if (candidate.parentId) {
                  const arr = childrenByParent.get(candidate.parentId) ?? [];
                  arr.push(candidate);
                  childrenByParent.set(candidate.parentId, arr);
                }
              }

              const recoloredNodeIds = new Set<string>([nodeId]);
              const queue: string[] = [nodeId];
              while (queue.length > 0) {
                const currId = queue.shift()!;
                for (const child of childrenByParent.get(currId) ?? []) {
                  if (recoloredNodeIds.has(child.id)) continue;
                  const childAccent = (child.accentColor || '#2563EB').toLowerCase();
                  if (childAccent === prevAccent) {
                    recoloredNodeIds.add(child.id);
                    queue.push(child.id);
                  }
                }
              }

              if (recoloredNodeIds.size > 1) {
                nextNodes = nextNodes.map((n) =>
                  recoloredNodeIds.has(n.id) && n.id !== nodeId
                    ? { ...n, accentColor: nextAccent }
                    : n
                );
              }

              nextEdges = prev.edges.map((edge) => {
                const connectsToParent =
                  Boolean(targetNode.parentId) &&
                  ((edge.sourceId === targetNode.parentId && edge.targetId === nodeId) ||
                    (edge.sourceId === nodeId && edge.targetId === targetNode.parentId));
                const insideRecoloredSubtree =
                  recoloredNodeIds.has(edge.sourceId) && recoloredNodeIds.has(edge.targetId);
                const edgeColorLower = (edge.color || '').toLowerCase();
                const isMatchingOutgoingBranch =
                  recoloredNodeIds.has(edge.sourceId) &&
                  edge.targetId !== targetNode.parentId &&
                  (!edgeColorLower ||
                    edgeColorLower === prevAccent ||
                    (edge.sourceId === nodeId && edgeColorLower === '#64748b'));

                if (connectsToParent || insideRecoloredSubtree || isMatchingOutgoingBranch) {
                  return { ...edge, color: nextAccent };
                }
                return edge;
              });
            }
          }

          const updated = {
            ...prev,
            frames: nextFrames,
            nodes: nextNodes,
            edges: nextEdges,
          };
          return isTimeframeAutoPlacement
            ? organizeBoardByTemplate(updated, 'timeframe')
            : updated;
        },
        true,
        shouldReorganize
      );

      if (
        !shouldReorganize &&
        autoOrganizeRef.current &&
        (patch.title !== undefined || patch.body !== undefined)
      ) {
        if (autoResizeOrganizeTimerRef.current !== null) {
          window.clearTimeout(autoResizeOrganizeTimerRef.current);
        }
        autoResizeOrganizeTimerRef.current = window.setTimeout(() => {
          autoResizeOrganizeTimerRef.current = null;
          if (!autoOrganizeRef.current) return;
          setBoard((prev) => {
            const next = organizeBoardByTemplate(prev);
            scheduleBoardSync(next);
            return next;
          });
        }, 450);
      }
    },
    [commitBoardChange, scheduleBoardSync]
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      const target = boardRef.current.nodes.find((n) => n.id === nodeId);
      if (!target) return;

      let copyX = target.x + 36;
      let copyY = target.y + 36;
      let copyWidth = target.width;
      let expandedFrameUpdate: { id: string; height: number } | null = null;

      if (target.kind === 'text') {
        const activeExpanded = getVisibleFrames(boardRef.current.frames ?? []).filter(
          (f) => !f.collapsed
        );
        const enclosing = findEnclosingFrame(target, activeExpanded);
        if (!enclosing) {
          showToast('Fitur Input Teks tidak bisa diterapkan di luar frame.', 3400);
          return;
        }
        const siblings = getGroupedNodesInFrame(enclosing, boardRef.current.nodes);
        const slot = resolveNonOverlappingTextSlotInFrame({
          node: { ...target, id: '__dup_text__' },
          desiredX: target.x,
          desiredY: target.y + estimateNodeHeight(target) + 10,
          frame: enclosing,
          siblingNodes: siblings,
          anchorNode: target,
          preferAlignToAnchor: true,
          allowFrameExpand: true,
        });
        copyX = slot.x;
        copyY = slot.y;
        copyWidth = slot.width;
        if (slot.expandedFrameHeight) {
          expandedFrameUpdate = {
            id: enclosing.id,
            height: Math.max(enclosing.height, slot.expandedFrameHeight),
          };
        }
      }

      const copy: CanvasNode = {
        ...structuredClone(target),
        id: `node-${crypto.randomUUID().slice(0, 8)}`,
        x: copyX,
        y: copyY,
        width: copyWidth,
        title: target.title ? `${target.title} (Salinan)` : '',
      };
      commitBoardChange((prev) => {
        if (target.kind !== 'text') {
          const safe = appendRegularNodeSafely(prev, copy);
          return {
            ...prev,
            frames: safe.frames,
            nodes: safe.nodes,
          };
        }
        return {
          ...prev,
          frames: expandedFrameUpdate
            ? (prev.frames ?? []).map((f) =>
                f.id === expandedFrameUpdate!.id
                  ? { ...f, height: Math.max(f.height, expandedFrameUpdate!.height) }
                  : f
              )
            : prev.frames,
          nodes: [...prev.nodes, copy],
        };
      });
      setSelectedNodeId(copy.id);
    },
    [commitBoardChange, showToast]
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      commitBoardChange(
        (prev) => ({
          ...prev,
          nodes: prev.nodes
            .filter((n) => n.id !== nodeId)
            .map((n) => (n.parentId === nodeId ? { ...n, parentId: null } : n)),
          edges: prev.edges.filter((e) => e.sourceId !== nodeId && e.targetId !== nodeId),
        }),
        true,
        true
      );
      if (selectedNodeId === nodeId) setSelectedNodeId(null);
      if (connectSourceId === nodeId) setConnectSourceId(null);
      setSelectedEdgeId((prev) => {
        if (!prev) return null;
        const stillExists = boardRef.current.edges.some(
          (e) => e.id === prev && e.sourceId !== nodeId && e.targetId !== nodeId
        );
        return stillExists ? prev : null;
      });
    },
    [commitBoardChange, connectSourceId, selectedNodeId]
  );

  const handleConnectClick = useCallback(
    (nodeId: string) => {
      if (!connectSourceId) {
        setConnectSourceId(nodeId);
        setTool('connect');
        showToast('Pilih node tujuan untuk membuat koneksi cabang.');
        return;
      }
      if (connectSourceId === nodeId) {
        setConnectSourceId(null);
        return;
      }
      const exists = boardRef.current.edges.some(
        (e) =>
          (e.sourceId === connectSourceId && e.targetId === nodeId) ||
          (e.sourceId === nodeId && e.targetId === connectSourceId)
      );
      if (!exists) {
        const srcNode = boardRef.current.nodes.find((n) => n.id === connectSourceId);
        const dstNode = boardRef.current.nodes.find((n) => n.id === nodeId);
        const isFishboneIntoHead =
          boardRef.current.templateId === 'fishbone' && dstNode?.kind === 'fishbone-head';
        const newEdge: CanvasEdge = {
          id: `edge-${crypto.randomUUID().slice(0, 8)}`,
          sourceId: connectSourceId,
          targetId: nodeId,
          color: srcNode?.accentColor || '#2563EB',
          style: getDefaultEdgeStyle(boardRef.current.templateId),
        };
        commitBoardChange(
          (prev) => ({
            ...prev,
            nodes: prev.nodes.map((n) => {
              if (isFishboneIntoHead) {
                return n.id === connectSourceId && !n.parentId
                  ? { ...n, parentId: nodeId, kind: 'fishbone-cat' }
                  : n;
              }
              return n.id === nodeId && !n.parentId ? { ...n, parentId: connectSourceId } : n;
            }),
            edges: [...prev.edges, newEdge],
          }),
          true,
          true
        );
        showToast('Kedua node berhasil dihubungkan.');
      } else {
        showToast('Kedua node tersebut sudah terhubung.');
      }
      setConnectSourceId(null);
      setTool('select');
    },
    [commitBoardChange, connectSourceId, getDefaultEdgeStyle, showToast]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      commitBoardChange(
        (prev) => {
          const targetEdge = prev.edges.find((e) => e.id === edgeId);
          if (!targetEdge) return prev;
          const remainingEdges = prev.edges.filter((e) => e.id !== edgeId);
          return {
            ...prev,
            nodes: prev.nodes.map((n) => {
              if (n.id === targetEdge.targetId && n.parentId === targetEdge.sourceId) {
                return { ...n, parentId: null };
              }
              if (n.id === targetEdge.sourceId && n.parentId === targetEdge.targetId) {
                return { ...n, parentId: null };
              }
              return n;
            }),
            edges: remainingEdges,
          };
        },
        true,
        true
      );
      if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
      showToast('Garis penghubung dihapus.');
    },
    [commitBoardChange, selectedEdgeId, showToast]
  );

  const handleUpdateEdgesColor = useCallback(
    (edgeIds: string[], color: string, live = false) => {
      if (edgeIds.length === 0) return;
      const targetSet = new Set(edgeIds);
      let shouldRecordHistory = true;

      if (live) {
        if (edgeColorHistoryTimerRef.current !== null) {
          shouldRecordHistory = false;
          window.clearTimeout(edgeColorHistoryTimerRef.current);
        }
        edgeColorHistoryTimerRef.current = window.setTimeout(() => {
          edgeColorHistoryTimerRef.current = null;
        }, 700);
      } else if (edgeColorHistoryTimerRef.current !== null) {
        window.clearTimeout(edgeColorHistoryTimerRef.current);
        edgeColorHistoryTimerRef.current = null;
      }

      commitBoardChange(
        (prev) => ({
          ...prev,
          edges: prev.edges.map((e) => (targetSet.has(e.id) ? { ...e, color } : e)),
        }),
        shouldRecordHistory
      );
    },
    [commitBoardChange]
  );

  // Frame CRUD & Grouping Handlers
  const handleAddFrame = useCallback(() => {
    const existingFrames = boardRef.current.frames ?? [];
    const presetColor =
      FRAME_COLOR_PRESETS[existingFrames.length % FRAME_COLOR_PRESETS.length].value;
    const selected = selectedNodeId
      ? boardRef.current.nodes.find((n) => n.id === selectedNodeId)
      : null;

    let bounds: { x: number; y: number; width: number; height: number };
    if (selected) {
      const fitted = computeFitBoundsForNodes([selected], {
        top: 68,
        right: 48,
        bottom: 48,
        left: 48,
      });
      bounds = fitted
        ? {
            x: fitted.x,
            y: fitted.y,
            width: Math.max(420, fitted.width),
            height: Math.max(300, fitted.height),
          }
        : { x: selected.x - 48, y: selected.y - 68, width: 420, height: 300 };
    } else {
      const w = window.innerWidth;
      const isMobile = w < 768;
      const h = Math.max(200, window.innerHeight - 56 - (isMobile ? 68 : 72));
      const defaultW = Math.min(540, Math.max(320, Math.round(w * 0.65 / zoom)));
      const defaultH = 360;
      const jitter = (existingFrames.length % 4) * 20;
      bounds = {
        x: Math.round((w / 2 - pan.x) / zoom - defaultW / 2 + jitter),
        y: Math.round((h / 2 - pan.y) / zoom - defaultH / 2 + jitter),
        width: defaultW,
        height: defaultH,
      };
    }

    const frame = createBlankFrame({
      ...bounds,
      title: `Grup Frame ${existingFrames.length + 1}`,
      color: presetColor,
    });

    commitBoardChange((prev) => ({
      ...prev,
      frames: [...(prev.frames ?? []), frame],
    }));
    setSelectedFrameId(frame.id);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setTool('select');
    showToast('Frame dibuat. Ubah nama atau warna langsung pada header frame.');
  }, [commitBoardChange, pan.x, pan.y, selectedNodeId, showToast, zoom]);

  const handleMoveFrame = useCallback(
    (
      frameId: string,
      x: number,
      y: number,
      nodeMoves: { id: string; x: number; y: number }[],
      commit = false
    ) => {
      const moveMap = new Map<string, { x: number; y: number }>();
      for (const m of nodeMoves) {
        moveMap.set(m.id, { x: m.x, y: m.y });
      }

      if (!commit) {
        if (!frameDragOriginBoardRef.current) {
          frameDragOriginBoardRef.current = boardRef.current;
        }
        setBoard((prev) => {
          const next: BoardDocument = {
            ...prev,
            frames: (prev.frames ?? []).map((f) =>
              f.id === frameId ? { ...f, x, y } : f
            ),
            nodes:
              moveMap.size > 0
                ? prev.nodes.map((n) => {
                    const m = moveMap.get(n.id);
                    return m ? { ...n, x: m.x, y: m.y } : n;
                  })
                : prev.nodes,
            updatedAt: Date.now(),
          };
          scheduleBoardSync(next);
          return next;
        });
        return;
      }

      const originSnapshot = frameDragOriginBoardRef.current;
      frameDragOriginBoardRef.current = null;
      setBoard((prev) => {
        const next: BoardDocument = {
          ...prev,
          frames: (prev.frames ?? []).map((f) =>
            f.id === frameId ? { ...f, x, y } : f
          ),
          nodes:
            moveMap.size > 0
              ? prev.nodes.map((n) => {
                  const m = moveMap.get(n.id);
                  return m ? { ...n, x: m.x, y: m.y } : n;
                })
              : prev.nodes,
          updatedAt: Date.now(),
        };
        if (originSnapshot) {
          setPast((p) => [...p.slice(-39), originSnapshot]);
          setFuture([]);
        }
        scheduleBoardSync(next);
        return next;
      });
    },
    [scheduleBoardSync]
  );

  const reconcileFrameTextNodes = useCallback(
    (
      prevFrame: CanvasFrame,
      targetFrame: CanvasFrame,
      nodes: CanvasNode[],
      nextExpanded: CanvasFrame[]
    ): { nodes: CanvasNode[]; frameHeight: number } =>
      reconcileFrameTextNodesPure(prevFrame, targetFrame, nodes, nextExpanded),
    []
  );

  const handleResizeFrame = useCallback(
    (frameId: string, width: number, height: number, commit = false) => {
      const applyFrameResize = (prev: BoardDocument): BoardDocument => {
        const prevFrame = (prev.frames ?? []).find((f) => f.id === frameId);
        let nextFrames = (prev.frames ?? []).map((f) =>
          f.id === frameId ? { ...f, width, height } : f
        );
        const resizedFrame = nextFrames.find((f) => f.id === frameId);
        const nextExpanded = getVisibleFrames(nextFrames).filter((f) => !f.collapsed);

        let nextNodes = prev.nodes;
        if (prevFrame && resizedFrame && !resizedFrame.collapsed) {
          const reconciled = reconcileFrameTextNodes(
            prevFrame,
            resizedFrame,
            prev.nodes,
            nextExpanded
          );
          nextNodes = reconciled.nodes;
          if (reconciled.frameHeight > resizedFrame.height) {
            nextFrames = nextFrames.map((f) =>
              f.id === frameId ? { ...f, height: reconciled.frameHeight } : f
            );
          }
        }

        return {
          ...prev,
          frames: nextFrames,
          nodes: nextNodes,
          updatedAt: Date.now(),
        };
      };

      if (!commit) {
        if (!frameDragOriginBoardRef.current) {
          frameDragOriginBoardRef.current = boardRef.current;
        }
        setBoard((prev) => {
          const next = applyFrameResize(prev);
          scheduleBoardSync(next);
          return next;
        });
        return;
      }

      const originSnapshot = frameDragOriginBoardRef.current;
      frameDragOriginBoardRef.current = null;
      setBoard((prev) => {
        const next = applyFrameResize(prev);
        if (originSnapshot) {
          setPast((p) => [...p.slice(-39), originSnapshot]);
          setFuture([]);
        }
        scheduleBoardSync(next);
        return next;
      });
    },
    [reconcileFrameTextNodes, scheduleBoardSync]
  );

  const handleUpdateFrame = useCallback(
    (frameId: string, patch: Partial<CanvasFrame>, recordHistory = true) => {
      let shouldRecordHistory = recordHistory;
      if (!recordHistory) {
        if (frameEditHistoryTimerRef.current !== null) {
          shouldRecordHistory = false;
          window.clearTimeout(frameEditHistoryTimerRef.current);
        } else {
          shouldRecordHistory = true;
        }
        frameEditHistoryTimerRef.current = window.setTimeout(() => {
          frameEditHistoryTimerRef.current = null;
        }, 700);
      } else if (frameEditHistoryTimerRef.current !== null) {
        window.clearTimeout(frameEditHistoryTimerRef.current);
        frameEditHistoryTimerRef.current = null;
      }

      commitBoardChange(
        (prev) => {
          const prevFrame = (prev.frames ?? []).find((f) => f.id === frameId);
          let nextFrames = (prev.frames ?? []).map((f) =>
            f.id === frameId ? { ...f, ...patch } : f
          );
          const updatedFrame = nextFrames.find((f) => f.id === frameId);
          const geometryChanged =
            patch.x !== undefined ||
            patch.y !== undefined ||
            patch.width !== undefined ||
            patch.height !== undefined ||
            patch.collapsed === false;
          const nextExpanded = getVisibleFrames(nextFrames).filter((f) => !f.collapsed);

          let nextNodes = prev.nodes;
          if (geometryChanged && prevFrame && updatedFrame && !updatedFrame.collapsed) {
            const reconciled = reconcileFrameTextNodes(
              prevFrame,
              updatedFrame,
              prev.nodes,
              nextExpanded
            );
            nextNodes = reconciled.nodes;
            if (reconciled.frameHeight > updatedFrame.height) {
              nextFrames = nextFrames.map((f) =>
                f.id === frameId ? { ...f, height: reconciled.frameHeight } : f
              );
            }
          }

          return {
            ...prev,
            frames: nextFrames,
            nodes: nextNodes,
          };
        },
        shouldRecordHistory
      );
    },
    [commitBoardChange, reconcileFrameTextNodes]
  );

  const handleFitFrameToNodes = useCallback(
    (frameId: string) => {
      const targetFrame = (boardRef.current.frames ?? []).find((f) => f.id === frameId);
      if (!targetFrame) return;
      const grouped = getGroupedNodesInFrame(targetFrame, boardRef.current.nodes);
      const fitted = computeFitBoundsForNodes(grouped);
      if (!fitted) {
        showToast('Belum ada node di dalam frame ini.');
        return;
      }
      commitBoardChange((prev) => {
        const prevFrame = (prev.frames ?? []).find((f) => f.id === frameId);
        let nextFrames = (prev.frames ?? []).map((f) =>
          f.id === frameId ? { ...f, ...fitted } : f
        );
        const fittedFrame = nextFrames.find((f) => f.id === frameId);
        const nextExpanded = getVisibleFrames(nextFrames).filter((f) => !f.collapsed);
        let nextNodes = prev.nodes;
        if (prevFrame && fittedFrame && !fittedFrame.collapsed) {
          const reconciled = reconcileFrameTextNodes(
            prevFrame,
            fittedFrame,
            prev.nodes,
            nextExpanded
          );
          nextNodes = reconciled.nodes;
          if (reconciled.frameHeight > fittedFrame.height) {
            nextFrames = nextFrames.map((f) =>
              f.id === frameId ? { ...f, height: reconciled.frameHeight } : f
            );
          }
        }

        return {
          ...prev,
          frames: nextFrames,
          nodes: nextNodes,
        };
      });
      showToast(`Ukuran frame disesuaikan dengan ${grouped.length} node.`);
    },
    [commitBoardChange, reconcileFrameTextNodes, showToast]
  );

  const handleDeleteFrame = useCallback(
    (frameId: string) => {
      const currentFrames = boardRef.current.frames ?? [];
      const deletedFrame = currentFrames.find((f) => f.id === frameId);
      const remainingExpanded = getVisibleFrames(
        currentFrames.filter((f) => f.id !== frameId)
      ).filter((f) => !f.collapsed);

      const orphanedTextIds = new Set<string>();
      if (deletedFrame) {
        for (const n of boardRef.current.nodes) {
          if (
            n.kind === 'text' &&
            isNodeInsideFrame(n, deletedFrame) &&
            !findEnclosingFrame(n, remainingExpanded)
          ) {
            orphanedTextIds.add(n.id);
          }
        }
      }

      commitBoardChange((prev) => {
        const nextFrames = (prev.frames ?? []).filter((f) => f.id !== frameId);
        if (orphanedTextIds.size === 0) {
          return {
            ...prev,
            frames: nextFrames,
          };
        }
        return {
          ...prev,
          frames: nextFrames,
          nodes: prev.nodes
            .filter((n) => !orphanedTextIds.has(n.id))
            .map((n) => (n.parentId && orphanedTextIds.has(n.parentId) ? { ...n, parentId: null } : n)),
          edges: prev.edges.filter(
            (e) => !orphanedTextIds.has(e.sourceId) && !orphanedTextIds.has(e.targetId)
          ),
        };
      });
      if (selectedFrameId === frameId) setSelectedFrameId(null);
      if (selectedNodeId && orphanedTextIds.has(selectedNodeId)) {
        setSelectedNodeId(null);
      }
      showToast(
        orphanedTextIds.size > 0
          ? 'Frame dihapus (Input Teks di dalamnya ikut terhapus karena hanya berlaku di dalam frame).'
          : 'Frame dihapus (node di dalamnya tetap tersimpan).'
      );
    },
    [commitBoardChange, selectedFrameId, selectedNodeId, showToast]
  );

  // Stamp Day & Time handler
  const handleInsertDateTimeStamp = useCallback(
    (formattedStamp: string) => {
      const isTimeframe = boardRef.current.templateId === 'timeframe';
      if (selectedNodeId) {
        handleUpdateNode(selectedNodeId, { timestampStamp: formattedStamp });
        showToast(
          isTimeframe
            ? `Node diposisikan otomatis ke slot waktu: ${formattedStamp}`
            : `Stamp waktu disisipkan: ${formattedStamp}`
        );
      } else {
        const center = getViewportCenterWorld();
        const node = createBlankNode({
          kind: 'note',
          x: center.x,
          y: center.y,
          title: `Catatan Waktu`,
          body: 'Ide atau keputusan rapat tercatat pada stempel waktu di bawah.',
          timestampStamp: formattedStamp,
          surfaceColor: '#EFF6FF',
          accentColor: '#2563EB',
        });
        commitBoardChange((prev) => {
          const next = {
            ...prev,
            nodes: [...prev.nodes, node],
          };
          return prev.templateId === 'timeframe'
            ? organizeBoardByTemplate(next, 'timeframe')
            : next;
        });
        setSelectedNodeId(node.id);
        showToast(
          isTimeframe
            ? `Node baru ditempatkan otomatis pada grid: ${formattedStamp}`
            : `Node baru dibuat dengan stamp: ${formattedStamp}`
        );
      }
    },
    [commitBoardChange, getViewportCenterWorld, handleUpdateNode, selectedNodeId, showToast]
  );

  // Zoom & Fit handlers
  const handleZoomIn = useCallback(() => {
    setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((z) => Math.max(0.25, Number((z - 0.15).toFixed(2))));
  }, []);

  const handleResetZoom = useCallback(() => {
    setZoom(1);
  }, []);

  const handleFitView = useCallback(() => {
    const nodes = boardRef.current.nodes;
    const frames = boardRef.current.frames ?? [];
    const isTimeframe = boardRef.current.templateId === 'timeframe';
    const isMobile = window.innerWidth < 768;
    const canvasH = Math.max(200, window.innerHeight - 56 - (isMobile ? 68 : 72));
    if (nodes.length === 0 && frames.length === 0 && !isTimeframe) {
      setPan({ x: window.innerWidth / 2, y: canvasH / 2 });
      setZoom(1);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + 180);
    }
    for (const f of frames) {
      const fh = f.collapsed ? 42 : f.height;
      minX = Math.min(minX, f.x);
      minY = Math.min(minY, f.y);
      maxX = Math.max(maxX, f.x + f.width);
      maxY = Math.max(maxY, f.y + fh);
    }
    if (isTimeframe) {
      const grid = computeTimeframeGrid(nodes);
      minX = Math.min(minX, grid.originX);
      minY = Math.min(minY, grid.originY);
      maxX = Math.max(maxX, grid.originX + grid.totalWidth);
      maxY = Math.max(maxY, grid.originY + grid.totalHeight);
    }
    const worldW = Math.max(300, maxX - minX + 180);
    const worldH = Math.max(250, maxY - minY + 140);
    const vw = window.innerWidth - (isMobile ? 32 : 120);
    const vh = Math.max(180, canvasH - (isMobile ? 28 : 48));
    const nextZoom = Math.min(1.2, Math.max(0.25, Math.min(vw / worldW, vh / worldH)));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    setZoom(nextZoom);
    setPan({
      x: window.innerWidth / 2 - centerX * nextZoom,
      y: canvasH / 2 - centerY * nextZoom,
    });
  }, []);

  // Apply Template (sample board)
  const handleApplyTemplate = useCallback(
    (tplId: TemplateId) => {
      const next = buildTemplateBoard(tplId, roomId);
      commitBoardChange(() => next);
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setSelectedFrameId(null);
      setTimeout(() => handleFitView(), 60);
      showToast(`Template "${next.title}" diterapkan.`);
    },
    [commitBoardChange, handleFitView, roomId, showToast]
  );

  // Create Empty Canvas (From Scratch)
  const handleCreateFromScratch = useCallback(() => {
    const next = buildFromScratchBoard(roomId);
    commitBoardChange(() => next);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setSelectedFrameId(null);
    setConnectSourceId(null);
    setTool('select');
    setPan({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    setZoom(1);
    showToast('Kanvas kosong (From Scratch) siap digunakan.');
  }, [commitBoardChange, roomId, showToast]);

  // Organize / Realign existing nodes into template pattern (preserving Frames & small-set order)
  const handleOrganizeLayout = useCallback(
    (targetTemplateId?: TemplateId) => {
      commitBoardChange((prev) => organizeBoardByTemplate(prev, targetTemplateId));
      if (targetTemplateId) {
        setTimeout(() => handleFitView(), 60);
      }
      const activeName = targetTemplateId ?? boardRef.current.templateId;
      const hasFrames = (boardRef.current.frames?.length ?? 0) > 0;
      showToast(
        hasFrames
          ? `Tata letak dirapikan sesuai pola ${activeName} (grup frame tetap terjaga).`
          : `Tata letak dirapikan sesuai pola ${activeName}.`
      );
    },
    [commitBoardChange, handleFitView, showToast]
  );

  const handleOrganizeFrame = useCallback(
    (frameId: string) => {
      commitBoardChange((prev) => organizeBoardByTemplate(prev, undefined, frameId));
      showToast('Node di dalam frame berhasil dirapikan.');
    },
    [commitBoardChange, showToast]
  );

  const handleToggleAutoOrganize = useCallback(() => {
    setAutoOrganize((prev) => {
      const next = !prev;
      if (next) {
        commitBoardChange((b) => organizeBoardByTemplate(b));
        showToast('Auto-Rapikan diaktifkan: ukuran & cabang otomatis tersusun rapi.');
      } else {
        if (autoResizeOrganizeTimerRef.current !== null) {
          window.clearTimeout(autoResizeOrganizeTimerRef.current);
          autoResizeOrganizeTimerRef.current = null;
        }
        showToast('Auto-Rapikan dimatikan.');
      }
      return next;
    });
  }, [commitBoardChange, showToast]);

  // Presentation Mode: sequential node ordering & camera focus
  const presentationOrder = useMemo(
    () => buildPresentationOrder(board.nodes, board.edges, board.templateId),
    [board.edges, board.nodes, board.templateId]
  );

  const presentationIndex = useMemo(() => {
    if (presentationOrder.length === 0) return -1;
    const idx = selectedNodeId ? presentationOrder.findIndex((n) => n.id === selectedNodeId) : -1;
    return idx >= 0 ? idx : 0;
  }, [presentationOrder, selectedNodeId]);

  const focusNodeInViewport = useCallback((node: CanvasNode) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const nodeW = node.width || 248;
    const nodeH = estimateNodeHeight(node);
    const marginX = vw < 640 ? 44 : 160;
    const marginY = vh < 640 ? 156 : 190;
    const availW = Math.max(220, vw - marginX);
    const availH = Math.max(180, vh - marginY);
    const fitZoom = Math.min(availW / (nodeW + 56), availH / (nodeH + 56));
    const targetZoom = Math.min(2.15, Math.max(0.8, Number(fitZoom.toFixed(2))));

    const nodeCenterX = node.x + nodeW / 2;
    const nodeCenterY = node.y + nodeH / 2;
    const safeCenterY = (vh - 68) / 2;

    setZoom(targetZoom);
    setPan({
      x: vw / 2 - nodeCenterX * targetZoom,
      y: safeCenterY - nodeCenterY * targetZoom,
    });
  }, []);

  const handleStartPresentation = useCallback(() => {
    if (presentationOrder.length === 0) {
      showToast('Tambahkan minimal satu node terlebih dahulu untuk memulai presentasi.');
      return;
    }
    prePresentViewportRef.current = { pan, zoom };
    const startNode =
      (selectedNodeId ? presentationOrder.find((n) => n.id === selectedNodeId) : null) ??
      presentationOrder[0];

    setShowTemplates(false);
    setShowCollab(false);
    setShowEncryption(false);
    setMediaModalNodeId(null);
    setConnectSourceId(null);
    setSelectedEdgeId(null);
    setSelectedFrameId(null);
    setTool('select');
    setPresentationAutoPlay(false);
    setIsPresenting(true);
    setSelectedNodeId(startNode.id);
    focusNodeInViewport(startNode);
  }, [focusNodeInViewport, pan, presentationOrder, selectedNodeId, showToast, zoom]);

  const handleExitPresentation = useCallback(() => {
    setIsPresenting(false);
    setPresentationAutoPlay(false);
    if (prePresentViewportRef.current) {
      setPan(prePresentViewportRef.current.pan);
      setZoom(prePresentViewportRef.current.zoom);
      prePresentViewportRef.current = null;
    }
  }, []);

  const handleStepPresentation = useCallback(
    (delta: -1 | 1) => {
      if (presentationOrder.length === 0) return;
      const baseIdx = presentationIndex >= 0 ? presentationIndex : 0;
      const nextIdx = (baseIdx + delta + presentationOrder.length) % presentationOrder.length;
      const nextNode = presentationOrder[nextIdx];
      setSelectedNodeId(nextNode.id);
      focusNodeInViewport(nextNode);
    },
    [focusNodeInViewport, presentationIndex, presentationOrder]
  );

  const handleSelectNode = useCallback(
    (nodeId: string | null) => {
      if (nodeId !== selectedNodeId) {
        setActiveTextTarget('title');
        setActiveTextSelection(null);
      }
      setSelectedNodeId(nodeId);
      if (nodeId) {
        setSelectedEdgeId(null);
        setSelectedFrameId(null);
      }
      if (isPresenting && nodeId) {
        const target = boardRef.current.nodes.find((n) => n.id === nodeId);
        if (target) focusNodeInViewport(target);
      }
    },
    [focusNodeInViewport, isPresenting, selectedNodeId]
  );

  const handleSelectEdge = useCallback(
    (edgeId: string | null) => {
      if (isPresenting) return;
      setSelectedEdgeId(edgeId);
      if (edgeId) {
        setSelectedNodeId(null);
        setSelectedFrameId(null);
      }
    },
    [isPresenting]
  );

  const handleSelectFrame = useCallback(
    (frameId: string | null) => {
      if (isPresenting) return;
      setSelectedFrameId(frameId);
      if (frameId) {
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
      }
    },
    [isPresenting]
  );

  const handleFocusTextTarget = useCallback(
    (nodeId: string, target: NodeTextTarget) => {
      setSelectedNodeId(nodeId);
      setSelectedEdgeId(null);
      setSelectedFrameId(null);
      setActiveTextTarget(target);
    },
    []
  );

  useEffect(() => {
    if (!isPresenting || !presentationAutoPlay || presentationOrder.length <= 1) return;
    const timer = window.setInterval(() => {
      handleStepPresentation(1);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [handleStepPresentation, isPresenting, presentationAutoPlay, presentationOrder.length]);

  // Save Visual Media to existing or newly created node
  const handleSaveMedia = useCallback(
    (media: MediaAttachment | null) => {
      if (pendingMediaNewNode && media) {
        const center = getViewportCenterWorld();
        const node = createBlankNode({
          kind: 'media',
          x: center.x,
          y: center.y,
          width: 280,
          title: media.caption || 'Media Visual',
          media,
          accentColor: '#2563EB',
        });
        commitBoardChange((prev) => {
          const safe = appendRegularNodeSafely(prev, node);
          return {
            ...prev,
            frames: safe.frames,
            nodes: safe.nodes,
          };
        });
        setSelectedNodeId(node.id);
      } else if (mediaModalNodeId) {
        handleUpdateNode(mediaModalNodeId, { media });
      }
      setPendingMediaNewNode(false);
      setMediaModalNodeId(null);
    },
    [
      commitBoardChange,
      getViewportCenterWorld,
      handleUpdateNode,
      mediaModalNodeId,
      pendingMediaNewNode,
    ]
  );

  // Cursor broadcasting
  const handleCursorMove = useCallback(
    (worldPos: { x: number; y: number } | null) => {
      const now = performance.now();
      if (now - cursorThrottleRef.current < 65) return;
      cursorThrottleRef.current = now;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'cursor:move',
            cursor: worldPos,
            selectedNodeId,
          })
        );
      }
    },
    [selectedNodeId]
  );

  // Client-Side Save Local (.json)
  const handleSaveLocal = useCallback(() => {
    try {
      const saved = saveBoardLocal(boardRef.current);
      if (e2eeEnabledRef.current) {
        showToast(
          `File "${saved.filename}" diunduh (tersimpan tidak terenkripsi di perangkat).`,
          3800
        );
      } else {
        showToast(`File cadangan "${saved.filename}" selesai diunduh.`);
      }
    } catch (err) {
      console.error('Save local failed:', err);
      showToast('Gagal menyimpan file cadangan .json ke perangkat.');
    }
  }, [showToast]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!isLockedRef.current) {
          handleSaveLocal();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (!isInput) {
          e.preventDefault();
          if (e.shiftKey) handleRedo();
          else handleUndo();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (!isInput) {
          e.preventDefault();
          handleRedo();
        }
        return;
      }

      if (isInput) return;

      if (isPresenting) {
        if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
          e.preventDefault();
          handleExitPresentation();
        } else if (
          e.key === 'ArrowRight' ||
          e.key === 'ArrowDown' ||
          e.key === 'PageDown' ||
          e.key === ' ' ||
          e.key === 'Enter'
        ) {
          e.preventDefault();
          handleStepPresentation(1);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
          e.preventDefault();
          handleStepPresentation(-1);
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (showTemplates || showCollab || showEncryption || Boolean(mediaModalNodeId)) {
        return;
      }

      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        handleStartPresentation();
      }
      if (e.key === 'v' || e.key === 'V') {
        setTool('select');
        setConnectSourceId(null);
      }
      if (e.key === 'h' || e.key === 'H') {
        setTool('pan');
        setConnectSourceId(null);
      }
      if (e.key === 'c' || e.key === 'C') setTool('connect');
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        handleAddFloatingNode();
      }
      if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        handleAddTextNode();
      }
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        handleAddTableNode();
      }
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        handleAddMediaNode();
      }
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        handleAddStickyNote();
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        handleAddFrame();
      }
      if (e.key === 'Tab' && selectedNodeId) {
        e.preventDefault();
        handleSpawnChild(selectedNodeId);
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedNodeId) {
        e.preventDefault();
        handleDeleteNode(selectedNodeId);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedEdgeId) {
        e.preventDefault();
        handleDeleteEdge(selectedEdgeId);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedFrameId) {
        e.preventDefault();
        handleDeleteFrame(selectedFrameId);
      }
      if (e.key === '=' || e.key === '+') handleZoomIn();
      if (e.key === '-') handleZoomOut();
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        handleOrganizeLayout();
      }
      if (e.key === 'Escape') {
        setConnectSourceId(null);
        setSelectedEdgeId(null);
        setSelectedFrameId(null);
        setTool('select');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleAddFloatingNode,
    handleAddFrame,
    handleAddMediaNode,
    handleAddStickyNote,
    handleAddTableNode,
    handleAddTextNode,
    handleDeleteEdge,
    handleDeleteFrame,
    handleDeleteNode,
    handleExitPresentation,
    handleOrganizeLayout,
    handleRedo,
    handleSaveLocal,
    handleSpawnChild,
    handleStartPresentation,
    handleStepPresentation,
    handleUndo,
    handleZoomIn,
    handleZoomOut,
    isPresenting,
    mediaModalNodeId,
    selectedEdgeId,
    selectedFrameId,
    selectedNodeId,
    showCollab,
    showEncryption,
    showTemplates,
  ]);

  // E2EE & Server Access Controls
  const handleToggleE2ee = async (enabled: boolean) => {
    if (!isOwnerRef.current) {
      showToast('Hanya pembuat ruang yang dapat mengubah mode enkripsi ruang.');
      return;
    }
    setE2eeEnabled(enabled);
    e2eeEnabledRef.current = enabled;
    if (enabled && !cryptoKey) {
      const b64 = generateRoomKeyBase64();
      const session = await deriveSessionFromRawKey(b64, roomId);
      setRoomKeyBase64(b64);
      setCryptoKey(session.key);
      cryptoKeyRef.current = session.key;
      accessVerifierRef.current = session.accessVerifier;
      passwordProtectedRef.current = false;
      setKeyFingerprint(session.keyFingerprint);
      setHashKey(b64);
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'room:set-access',
            accessVerifier: session.accessVerifier,
            passwordProtected: false,
          })
        );
      }
    } else if (!enabled) {
      setHashKey(null);
    } else if (enabled && roomKeyBase64) {
      setHashKey(roomKeyBase64);
    }
    await transmitBoardSync(boardRef.current);
  };

  const handleSetPassphrase = async (passphrase: string) => {
    if (!isOwnerRef.current) {
      showToast('Hanya pembuat ruang yang dapat mengatur kata sandi ruang.');
      return;
    }
    const session = await deriveAccessVerifierFromPassphrase(passphrase, roomId);
    setCryptoKey(session.key);
    cryptoKeyRef.current = session.key;
    accessVerifierRef.current = session.accessVerifier;
    passwordProtectedRef.current = true;
    setRoomKeyBase64(session.keyBase64Url);
    setKeyFingerprint(session.keyFingerprint);
    setE2eeEnabled(true);
    e2eeEnabledRef.current = true;
    // Strip key from URL hash so passphrase stays secret
    setHashKey(null);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'room:set-access',
          accessVerifier: session.accessVerifier,
          passwordProtected: true,
        })
      );
    }
    await transmitBoardSync(boardRef.current);
    showToast('Kata sandi kuat & verifikasi server diterapkan.');
  };

  const handleRotateRandomKey = async () => {
    if (!isOwnerRef.current) {
      showToast('Hanya pembuat ruang yang dapat memutar kunci enkripsi.');
      return;
    }
    const b64 = generateRoomKeyBase64();
    const session = await deriveSessionFromRawKey(b64, roomId);
    setCryptoKey(session.key);
    cryptoKeyRef.current = session.key;
    accessVerifierRef.current = session.accessVerifier;
    passwordProtectedRef.current = false;
    setRoomKeyBase64(b64);
    setKeyFingerprint(session.keyFingerprint);
    setHashKey(b64);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'room:set-access',
          accessVerifier: session.accessVerifier,
          passwordProtected: false,
        })
      );
    }
    await transmitBoardSync(boardRef.current);
    showToast('Kunci enkripsi 256-bit baru dibuat.');
  };

  const handleInviteLoginSubmit = async ({
    name,
    color,
    passphrase,
  }: {
    name: string;
    color: string;
    passphrase: string;
  }): Promise<boolean> => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setDecryptError('Server belum terhubung. Tunggu sebentar lalu coba lagi.');
      return false;
    }

    setDecryptError(null);
    setUserName(name);
    userNameRef.current = name;
    setUserColor(color);
    userColorRef.current = color;

    const session = await deriveAccessVerifierFromPassphrase(passphrase, roomId);

    // Hold candidate credentials until server verifies accessVerifier before sending room:init
    cryptoKeyRef.current = session.key;
    setCryptoKey(session.key);
    setRoomKeyBase64(session.keyBase64Url);
    setKeyFingerprint(session.keyFingerprint);
    accessVerifierRef.current = session.accessVerifier;
    passwordProtectedRef.current = true;

    const verified = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        if (pendingJoinResolverRef.current === finish) {
          pendingJoinResolverRef.current = null;
        }
        resolve(ok);
      };
      const timeoutId = window.setTimeout(() => finish(false), 10000);
      pendingJoinResolverRef.current = finish;

      ws.send(
        JSON.stringify({
          type: 'room:join',
          roomId,
          clientId: clientIdRef.current,
          ownerToken: getStoredOwnerToken(roomId),
          name,
          color,
          accessVerifier: session.accessVerifier,
          isInvite: true,
          authAttempt: true,
        })
      );
    });

    if (!verified) {
      accessVerifierRef.current = null;
      return false;
    }

    const url = new URL(window.location.href);
    url.searchParams.delete('invite');
    url.hash = '';
    window.history.replaceState(null, '', url.toString());

    showToast(`Selamat datang, ${name}! Verifikasi server & dekripsi berhasil.`);
    return true;
  };

  const handleCreateOwnRoom = async (
    keepCurrentCanvas = false,
    overrideBoard?: BoardDocument
  ) => {
    const newRoomId = generateRandomRoomId();
    createAndStoreOwnerToken(newRoomId);
    const freshB64 = generateRoomKeyBase64();
    const session = await deriveSessionFromRawKey(freshB64, newRoomId);

    roomExpiredStopReconnectRef.current = false;
    preferredLifetimeRef.current = DEFAULT_ROOM_LIFETIME_MINUTES;
    setExpiredRoomNotice(null);
    setSessionWarningBanner(null);
    setRoomLifetime(null);
    setRoomKeyBase64(freshB64);
    setCryptoKey(session.key);
    cryptoKeyRef.current = session.key;
    accessVerifierRef.current = session.accessVerifier;
    passwordProtectedRef.current = false;
    setKeyFingerprint(session.keyFingerprint);
    setE2eeEnabled(true);
    e2eeEnabledRef.current = true;
    setIsOwner(true);
    isOwnerRef.current = true;
    setPendingEncryptedEnvelope(null);
    setIsLockedNeedsPassphrase(false);
    isLockedRef.current = false;
    setInviteRoomNotFound(false);
    setCooldownLockedUntil(0);
    setFailedAuthAttempts(0);
    setDecryptError(null);
    setShowCollab(false);
    setShowEncryption(false);

    const nextBoard: BoardDocument = overrideBoard
      ? { ...overrideBoard, id: newRoomId, updatedAt: Date.now() }
      : keepCurrentCanvas
      ? { ...boardRef.current, id: newRoomId, updatedAt: Date.now() }
      : buildFromScratchBoard(newRoomId);

    boardRef.current = nextBoard;
    setBoard(nextBoard);
    setPast([]);
    setFuture([]);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setSelectedFrameId(null);
    setConnectSourceId(null);

    const url = new URL(window.location.href);
    url.searchParams.set('room', newRoomId);
    url.searchParams.delete('invite');
    url.hash = `k=${freshB64}`;
    window.history.replaceState(null, '', url.toString());
    setRoomId(newRoomId);
    showToast(`Ruang baru "${newRoomId}" dibuat — Anda sebagai Admin Ruang (Kontrol Penuh).`);
  };

  // Client-Side Import (.json)
  const applyImportedBoardToCurrentRoom = useCallback(
    (
      importedBoard: BoardDocument,
      byteLength: number,
      migratedFrom: number | null = null
    ) => {
      const boundBoard: BoardDocument = {
        ...importedBoard,
        id: roomIdRef.current,
        updatedAt: Date.now(),
      };
      commitBoardChange(() => boundBoard);
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setSelectedFrameId(null);
      setConnectSourceId(null);
      setPendingImportBackup(null);
      window.setTimeout(() => handleFitView(), 60);

      if (wsConnected && byteLength > MAX_WS_SAFE_BOARD_BYTES) {
        showToast(
          'Kanvas dipulihkan secara lokal, namun ukuran mendekati batas 3 MB sinkronisasi server.',
          4200
        );
      } else if (migratedFrom !== null) {
        showToast(
          `Proyek "${boundBoard.title}" dipulihkan & dimigrasi dari skema v${migratedFrom}.`,
          3800
        );
      } else {
        showToast(`Proyek "${boundBoard.title}" berhasil dipulihkan.`);
      }
    },
    [commitBoardChange, handleFitView, showToast, wsConnected]
  );

  const handleTriggerImportLocal = useCallback(() => {
    importFileInputRef.current?.click();
  }, []);

  const handleImportFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const result = await readAndParseLocalBoardFile(file, roomIdRef.current);
    if (!result.ok) {
      showToast(result.error, 4000);
      return;
    }

    const currentIsEmpty =
      boardRef.current.nodes.length === 0 &&
      boardRef.current.edges.length === 0 &&
      (boardRef.current.frames?.length ?? 0) === 0;
    if (currentIsEmpty) {
      applyImportedBoardToCurrentRoom(
        result.board,
        result.byteLength,
        result.migratedFrom
      );
      return;
    }

    setPendingImportBackup({
      board: result.board,
      filename: file.name,
      savedAt: result.savedAt,
      migratedFrom: result.migratedFrom,
      byteLength: result.byteLength,
    });
  };

  // Multi-format Export Handler
  const handleExport = async (format: ExportFormat) => {
    setExportingFormat(format);
    try {
      if (format === 'png') await exportAsPng(board, darkMode);
      else if (format === 'pdf') await exportAsPdf(board, darkMode);
      else if (format === 'docx') await exportAsDocx(board);
      else if (format === 'pptx') await exportAsPptx(board, darkMode);
      else if (format === 'md') exportAsMarkdown(board);
      showToast(`Ekspor ${format.toUpperCase()} selesai diunduh.`);
    } catch (err) {
      console.error('Export failed:', err);
      showToast(`Gagal mengekspor ${format.toUpperCase()}.`);
    } finally {
      setExportingFormat(null);
    }
  };

  // Collaboration Profile / Room Switching
  const handleUpdateProfile = (name: string, color: string) => {
    setUserName(name);
    userNameRef.current = name;
    setUserColor(color);
    userColorRef.current = color;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'presence:update', name, color }));
    }
    showToast('Profil kolaborator diperbarui.');
  };

  const handleJoinRoom = async (nextRoomId: string) => {
    if (nextRoomId === roomIdRef.current) {
      showToast('Anda sudah berada di ruang aktif ini.');
      return;
    }

    roomExpiredStopReconnectRef.current = false;
    preferredLifetimeRef.current = DEFAULT_ROOM_LIFETIME_MINUTES;
    setExpiredRoomNotice(null);
    setSessionWarningBanner(null);
    setRoomLifetime(null);
    setInviteRoomNotFound(false);
    setCooldownLockedUntil(0);
    setFailedAuthAttempts(0);
    setDecryptError(null);

    let roomExists = false;
    try {
      const resp = await fetch(`/api/rooms/${encodeURIComponent(nextRoomId)}`);
      if (resp.ok) {
        const info = await resp.json();
        roomExists = Boolean(info?.exists);
      }
    } catch {
      // Fallback to direct WS verification
    }

    const url = new URL(window.location.href);
    url.searchParams.set('room', nextRoomId);

    if (roomExists) {
      // Existing room: require server verification via CollaboratorInviteLogin before room:init
      accessVerifierRef.current = null;
      const existingOwner = Boolean(getStoredOwnerToken(nextRoomId));
      setIsOwner(existingOwner);
      isOwnerRef.current = existingOwner;
      setIsLockedNeedsPassphrase(true);
      isLockedRef.current = true;
      url.searchParams.set('invite', '1');
      url.hash = '';
      window.history.replaceState(null, '', url.toString());
      setRoomId(nextRoomId);
      setShowCollab(false);
      showToast(`Ruang "${nextRoomId}" ditemukan. Verifikasi sandi diperlukan.`);
      return;
    }

    // New room: generate fresh key + accessVerifier + ownerToken so server admits creator
    createAndStoreOwnerToken(nextRoomId);
    const freshB64 = generateRoomKeyBase64();
    const session = await deriveSessionFromRawKey(freshB64, nextRoomId);

    setRoomKeyBase64(freshB64);
    setCryptoKey(session.key);
    cryptoKeyRef.current = session.key;
    accessVerifierRef.current = session.accessVerifier;
    passwordProtectedRef.current = false;
    setKeyFingerprint(session.keyFingerprint);
    setE2eeEnabled(true);
    e2eeEnabledRef.current = true;
    setIsOwner(true);
    isOwnerRef.current = true;
    setIsLockedNeedsPassphrase(false);
    isLockedRef.current = false;
    setBoard(buildFromScratchBoard(nextRoomId));

    url.searchParams.delete('invite');
    url.hash = `k=${freshB64}`;
    window.history.replaceState(null, '', url.toString());
    setRoomId(nextRoomId);
    setShowCollab(false);
    showToast(`Ruang baru "${nextRoomId}" dibuat — Anda sebagai Admin Ruang (Kontrol Penuh).`);
  };

  const handleSetRoomLifetime = async (
    minutes: RoomLifetimeMinutes
  ): Promise<{ ok: boolean; message: string }> => {
    if (!isOwnerRef.current) {
      const msg =
        'Akses ditolak: hanya Admin pembuat ruang yang dapat mengubah masa hidup ruang.';
      showToast(msg);
      return { ok: false, message: msg };
    }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      const msg =
        'WebSocket belum terhubung. Tidak dapat mengatur batas waktu room.';
      showToast(msg);
      return { ok: false, message: msg };
    }

    if (pendingLifetimeResolverRef.current) {
      const prevResolve = pendingLifetimeResolverRef.current;
      pendingLifetimeResolverRef.current = null;
      prevResolve({ ok: false, message: 'Permintaan sebelumnya digantikan.' });
    }

    return new Promise<{ ok: boolean; message: string }>((resolve) => {
      let settled = false;
      const finish = (res: { ok: boolean; message: string }) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timerId);
        if (pendingLifetimeResolverRef.current === finish) {
          pendingLifetimeResolverRef.current = null;
        }
        resolve(res);
      };
      const timerId = window.setTimeout(() => {
        finish({
          ok: false,
          message: 'Server tidak merespons pengaturan waktu. Coba lagi.',
        });
      }, 6000);
      pendingLifetimeResolverRef.current = finish;

      ws.send(
        JSON.stringify({
          type: 'room:set-lifetime',
          lifetimeMinutes: minutes,
        })
      );
    });
  };

  const selectedNode = useMemo(
    () => board.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [board.nodes, selectedNodeId]
  );

  const selectedEdge = useMemo(
    () => board.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [board.edges, selectedEdgeId]
  );

  const mediaModalTargetNode = useMemo(
    () => board.nodes.find((n) => n.id === mediaModalNodeId) ?? null,
    [board.nodes, mediaModalNodeId]
  );

  const { remainingSessionText, sessionUrgency } = useMemo(() => {
    if (remainingSessionSeconds === null || !roomLifetime || expiredRoomNotice) {
      return { remainingSessionText: null, sessionUrgency: 'normal' as const };
    }
    const totalSec = Math.max(0, remainingSessionSeconds);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const formatted =
      hrs > 0
        ? `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
        : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    const urgency: 'normal' | 'warning' | 'critical' =
      totalSec <= 60 ? 'critical' : totalSec <= 300 ? 'warning' : 'normal';
    return { remainingSessionText: formatted, sessionUrgency: urgency };
  }, [expiredRoomNotice, remainingSessionSeconds, roomLifetime]);

  const expiredModal = expiredRoomNotice && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 shadow-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-red-50 dark:bg-red-950/60 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Sesi Room Kolaborasi Berakhir
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                {expiredRoomNotice.roomId} ·{' '}
                {ROOM_LIFETIME_OPTIONS.find((o) => o.value === expiredRoomNotice.lifetimeMinutes)
                  ?.label ?? `${expiredRoomNotice.lifetimeMinutes} menit`}
              </p>
            </div>
          </div>
          {!isLockedNeedsPassphrase && (
            <button
              type="button"
              onClick={() => setExpiredRoomNotice(null)}
              aria-label="Tutup Notifikasi"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {expiredRoomNotice.reason} Server telah memutus paksa seluruh koneksi WebSocket dan menghapus data room tersebut dari memori pada pukul{' '}
          <strong className="font-mono">
            {new Date(expiredRoomNotice.expiredAt).toLocaleTimeString('id-ID', {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </strong>
          .
        </p>

        <div className="flex flex-col gap-2 pt-1">
          {!isLockedNeedsPassphrase && (
            <>
              <button
                type="button"
                onClick={() => handleCreateOwnRoom(true)}
                className="w-full h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors inline-flex items-center justify-center gap-2"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Lanjutkan Kanvas Ini di Room Baru</span>
              </button>
              <button
                type="button"
                onClick={handleSaveLocal}
                className="w-full h-10 px-4 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-2"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Simpan Lokal (.json)</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => handleCreateOwnRoom(false)}
            className="w-full h-10 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-2"
          >
            <PlusCircle className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Buat Room Kosong Baru (From Scratch)</span>
          </button>
        </div>
      </div>
    </div>
  );

  const importConfirmModal = pendingImportBackup && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Pulihkan Proyek dari File Lokal
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {pendingImportBackup.filename}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPendingImportBackup(null)}
            aria-label="Batal Impor"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-3 space-y-1 text-xs text-slate-600 dark:text-slate-300">
          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
            {pendingImportBackup.board.title || 'Kanvas Tanpa Judul'}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>{pendingImportBackup.board.nodes.length} node</span>
            <span aria-hidden="true">·</span>
            <span>{pendingImportBackup.board.edges.length} koneksi</span>
            {(pendingImportBackup.board.frames?.length ?? 0) > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{pendingImportBackup.board.frames?.length} frame</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{pendingImportBackup.board.templateId}</span>
          </div>
          {pendingImportBackup.savedAt && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Disimpan pada{' '}
              <span className="font-mono">
                {new Date(pendingImportBackup.savedAt).toLocaleString('id-ID')}
              </span>
            </div>
          )}
          {pendingImportBackup.migratedFrom !== null && (
            <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              Kompatibilitas aktif · dimigrasi otomatis dari skema v{pendingImportBackup.migratedFrom}
            </div>
          )}
        </div>

        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Ruang kolaborasi saat ini sudah memiliki isi kanvas. Pilih cara pemulihan yang Anda inginkan:
        </p>

        <div className="flex flex-col gap-2 pt-1">
          <button
            type="button"
            onClick={() =>
              applyImportedBoardToCurrentRoom(
                pendingImportBackup.board,
                pendingImportBackup.byteLength,
                pendingImportBackup.migratedFrom
              )
            }
            className="w-full h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors inline-flex items-center justify-center gap-2"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Timpa &amp; Muat ke Ruang Ini</span>
          </button>
          <button
            type="button"
            onClick={async () => {
              const target = pendingImportBackup.board;
              setPendingImportBackup(null);
              await handleCreateOwnRoom(false, target);
              window.setTimeout(() => handleFitView(), 80);
            }}
            className="w-full h-10 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold transition-colors inline-flex items-center justify-center gap-2"
          >
            <PlusCircle className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Buka di Ruang Baru</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (isLockedNeedsPassphrase) {
    return (
      <>
        <CollaboratorInviteLogin
          roomId={roomId}
          initialName={userName}
          initialColor={userColor}
          wsConnected={wsConnected}
          peerCount={Math.max(inviteMetaPeerCount, peers.length)}
          envelopeFingerprint={
            pendingEncryptedEnvelope?.keyFingerprint ?? inviteMetaFingerprint
          }
          decryptError={decryptError}
          cooldownLockedUntil={cooldownLockedUntil}
          failedAttempts={failedAuthAttempts}
          roomNotFound={inviteRoomNotFound}
          darkMode={darkMode}
          onToggleTheme={() => setDarkMode((d) => !d)}
          onSubmitLogin={handleInviteLoginSubmit}
          onCreateOwnRoom={() => handleCreateOwnRoom(false)}
        />
        {expiredModal}
      </>
    );
  }

  return (
    <div className="relative w-full h-[100dvh] flex flex-col overflow-hidden bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100">
      <input
        ref={importFileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleImportFileSelected}
        className="hidden"
        aria-hidden="true"
      />
      {!isPresenting && (
        <TopBar
          title={board.title}
          roomId={roomId}
          isOwner={isOwner}
          peerCount={Math.max(1, peers.length)}
          wsConnected={wsConnected}
          e2eeEnabled={e2eeEnabled}
          darkMode={darkMode}
          canPresent={presentationOrder.length > 0}
          exportingFormat={exportingFormat}
          remainingSessionText={remainingSessionText}
          sessionUrgency={sessionUrgency}
          onChangeTitle={(title) =>
            commitBoardChange((prev) => ({
              ...prev,
              title,
            }))
          }
          onOpenTemplates={() => setShowTemplates(true)}
          onOpenCollaboration={() => setShowCollab(true)}
          onOpenEncryption={() => setShowEncryption(true)}
          onStartPresentation={handleStartPresentation}
          onToggleTheme={() => setDarkMode((d) => !d)}
          onSaveLocal={handleSaveLocal}
          onTriggerImportLocal={handleTriggerImportLocal}
          onExport={handleExport}
        />
      )}

      {/* Contextual Rich Formatting Dock when a node or connector line is selected */}
      {!isPresenting && (selectedNode || selectedEdge) && (
        <NodeFormattingBar
          node={selectedNode}
          selectedEdge={selectedEdge}
          nodes={board.nodes}
          edges={board.edges}
          activeTextTarget={activeTextTarget}
          activeTextSelection={activeTextSelection}
          onChangeTextTarget={setActiveTextTarget}
          onTextSelectionChange={setActiveTextSelection}
          onUpdateNode={handleUpdateNode}
          onUpdateEdgesColor={handleUpdateEdgesColor}
          onDeleteEdge={handleDeleteEdge}
          onDeselectEdge={() => setSelectedEdgeId(null)}
          onSpawnChild={handleSpawnChild}
          onDuplicateNode={handleDuplicateNode}
          onDeleteNode={handleDeleteNode}
          onOpenMediaModal={(nid) => {
            setPendingMediaNewNode(false);
            setMediaModalNodeId(nid);
          }}
        />
      )}

      {/* Left Floating Creation & Navigation Toolbar (Desktop rail / Mobile launcher) */}
      {!isPresenting && (
        <FloatingToolbar
          tool={tool}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          onSelectTool={(t) => {
            setTool(t);
            if (t !== 'connect') setConnectSourceId(null);
          }}
          onAddFloatingNode={handleAddFloatingNode}
          onAddTextNode={handleAddTextNode}
          onAddTableNode={handleAddTableNode}
          onAddMediaNode={handleAddMediaNode}
          onAddStickyNote={handleAddStickyNote}
          onAddFrame={handleAddFrame}
          onUndo={handleUndo}
          onRedo={handleRedo}
        />
      )}

      {/* Infinite Floating Workspace Canvas */}
      <main
        className={
          isPresenting
            ? 'relative flex-1 w-full min-h-0 overflow-hidden'
            : 'relative flex-1 w-full min-h-0 overflow-hidden pt-14 pb-[68px] md:pb-[72px]'
        }
      >
        <CanvasWorkspace
          nodes={board.nodes}
          edges={board.edges}
          frames={board.frames ?? []}
          templateId={board.templateId}
          selectedNodeId={selectedNodeId}
          selectedEdgeId={selectedEdgeId}
          selectedFrameId={selectedFrameId}
          autoEditNodeId={autoEditNodeId}
          connectSourceId={connectSourceId}
          isPresenting={isPresenting}
          tool={tool}
          darkMode={darkMode}
          pan={pan}
          zoom={zoom}
          peers={peers}
          clientId={clientId}
          onChangePanZoom={(nextPan, nextZoom) => {
            setPan(nextPan);
            setZoom(nextZoom);
          }}
          onSelectNode={handleSelectNode}
          onSelectEdge={handleSelectEdge}
          onSelectFrame={handleSelectFrame}
          onClearAutoEdit={() => setAutoEditNodeId(null)}
          onFocusTextTarget={handleFocusTextTarget}
          onTextSelectionChange={setActiveTextSelection}
          onMoveNode={handleMoveNode}
          onResizeNode={handleResizeNode}
          onUpdateNode={handleUpdateNode}
          onMoveFrame={handleMoveFrame}
          onResizeFrame={handleResizeFrame}
          onUpdateFrame={handleUpdateFrame}
          onFitFrameToNodes={handleFitFrameToNodes}
          onOrganizeFrame={handleOrganizeFrame}
          onDeleteFrame={handleDeleteFrame}
          onSpawnChild={handleSpawnChild}
          onConnectClick={handleConnectClick}
          onDeleteEdge={handleDeleteEdge}
          onOpenMediaModal={(nid) => {
            setPendingMediaNewNode(false);
            setMediaModalNodeId(nid);
          }}
          onTextOutsideFrameAttempt={(reason) => {
            if (reason === 'overlap') {
              showToast('Posisi node dan Input Teks tidak boleh tumpang tindih.', 3400);
            } else if (reason === 'realigned') {
              showToast('Posisi diselaraskan sejajar agar tidak tumpang tindih.', 2800);
            } else {
              showToast('Fitur Input Teks tidak bisa diterapkan di luar frame.', 3400);
            }
          }}
          onCursorMove={handleCursorMove}
        />
      </main>

      {/* Floating Canvas Minimap */}
      {!isPresenting && (
        <CanvasMinimap
          nodes={board.nodes}
          edges={board.edges}
          frames={board.frames ?? []}
          selectedNodeId={selectedNodeId}
          selectedFrameId={selectedFrameId}
          pan={pan}
          zoom={zoom}
          darkMode={darkMode}
          onJumpToPan={(nextPan) => setPan(nextPan)}
        />
      )}

      {/* Bottom Floating Bar: Parallel Day/Time Stamp Input + Zoom Out / Zoom In + Rapikan */}
      {!isPresenting && (
        <BottomControlBar
          zoom={zoom}
          hasSelectedNode={Boolean(selectedNodeId)}
          autoOrganize={autoOrganize}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onResetZoom={handleResetZoom}
          onFitView={handleFitView}
          onInsertDateTimeStamp={handleInsertDateTimeStamp}
          onOrganizeLayout={() => handleOrganizeLayout()}
          onToggleAutoOrganize={handleToggleAutoOrganize}
        />
      )}

      {/* Presentation Mode Minimal Sequential HUD */}
      {isPresenting && (
        <PresentationHud
          currentIndex={presentationIndex}
          totalCount={presentationOrder.length}
          activeTitle={
            presentationIndex >= 0 ? presentationOrder[presentationIndex]?.title ?? '' : ''
          }
          autoPlay={presentationAutoPlay}
          onPrev={() => handleStepPresentation(-1)}
          onNext={() => handleStepPresentation(1)}
          onToggleAutoPlay={() => setPresentationAutoPlay((v) => !v)}
          onFitOverview={() => {
            setPresentationAutoPlay(false);
            handleFitView();
          }}
          onExit={handleExitPresentation}
        />
      )}

      {/* Low-Time Room Expiry Warning Banner */}
      {!isPresenting && sessionWarningBanner && !expiredRoomNotice && (
        <div className="fixed bottom-[76px] md:bottom-20 left-1/2 -translate-x-1/2 z-40 px-3.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/90 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 shadow-lg flex items-center gap-2.5 max-w-[calc(100vw-24px)] text-xs">
          <Clock3 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="font-medium">
            Sisa waktu room{' '}
            <strong className="font-mono">{remainingSessionText}</strong> — koneksi akan diputus &amp; room dihapus otomatis saat habis.
          </span>
          <button
            type="button"
            onClick={() => setSessionWarningBanner(null)}
            aria-label="Tutup Peringatan"
            className="p-0.5 rounded text-amber-700 dark:text-amber-300 hover:bg-amber-200/60 dark:hover:bg-amber-900/60 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Toast Notification (positioned cleanly below formatting bar when active) */}
      {toastMsg && (
        <div
          className={`fixed right-3 sm:right-5 z-50 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium shadow-lg border border-slate-700 pointer-events-none max-w-[calc(100vw-24px)] ${
            isPresenting ? 'top-4' : selectedNode || selectedEdge ? 'top-[120px]' : 'top-16'
          }`}
        >
          {toastMsg}
        </div>
      )}

      {/* Modals */}
      {showTemplates && (
        <TemplateModal
          currentTemplateId={board.templateId}
          isFromScratch={
            board.nodes.length === 0 &&
            board.edges.length === 0 &&
            (board.frames?.length ?? 0) === 0
          }
          onApplyTemplate={handleApplyTemplate}
          onRealignToTemplate={(tplId) => handleOrganizeLayout(tplId)}
          onCreateFromScratch={handleCreateFromScratch}
          onClose={() => setShowTemplates(false)}
        />
      )}

      {showCollab && (
        <CollaborationModal
          roomId={roomId}
          clientId={clientId}
          isOwner={isOwner}
          userName={userName}
          userColor={userColor}
          wsConnected={wsConnected}
          e2eeEnabled={e2eeEnabled}
          roomKeyBase64={roomKeyBase64}
          keyFingerprint={keyFingerprint}
          roomLifetime={roomLifetime}
          remainingSeconds={remainingSessionSeconds}
          peers={peers}
          onUpdateProfile={handleUpdateProfile}
          onJoinRoom={handleJoinRoom}
          onCreateNewRoom={() => handleCreateOwnRoom(false)}
          onSetPassphrase={handleSetPassphrase}
          onSetLifetime={handleSetRoomLifetime}
          onClose={() => setShowCollab(false)}
        />
      )}

      {showEncryption && (
        <EncryptionModal
          isOwner={isOwner}
          e2eeEnabled={e2eeEnabled}
          keyFingerprint={keyFingerprint}
          onToggleE2ee={handleToggleE2ee}
          onRotateRandomKey={handleRotateRandomKey}
          onOpenCollaboration={() => setShowCollab(true)}
          onClose={() => setShowEncryption(false)}
        />
      )}

      {expiredModal}
      {importConfirmModal}

      {mediaModalNodeId && (
        <MediaModal
          initialMedia={pendingMediaNewNode ? null : mediaModalTargetNode?.media}
          onSave={handleSaveMedia}
          onClose={() => {
            setPendingMediaNewNode(false);
            setMediaModalNodeId(null);
          }}
        />
      )}
    </div>
  );
}

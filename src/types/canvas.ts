export type FontFamilyOption =
  | 'Plus Jakarta Sans'
  | 'DM Sans'
  | 'Outfit'
  | 'Lora'
  | 'Fraunces'
  | 'Playfair Display'
  | 'JetBrains Mono';

export const FONT_FAMILIES: { label: string; value: FontFamilyOption; category: string }[] = [
  { label: 'Plus Jakarta Sans', value: 'Plus Jakarta Sans', category: 'Sans' },
  { label: 'DM Sans', value: 'DM Sans', category: 'Sans' },
  { label: 'Outfit', value: 'Outfit', category: 'Geometris' },
  { label: 'Lora', value: 'Lora', category: 'Serif' },
  { label: 'Fraunces', value: 'Fraunces', category: 'Editorial' },
  { label: 'Playfair Display', value: 'Playfair Display', category: 'Klasik' },
  { label: 'JetBrains Mono', value: 'JetBrains Mono', category: 'Mono' },
];

export type NodeTextTarget = 'title' | 'body';

export interface NodeTextStyle {
  fontFamily: FontFamilyOption;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
  align?: 'left' | 'center' | 'right';
}

export interface InlineTextSpan {
  start: number;
  end: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export type ColumnFormat =
  | 'text'
  | 'number'
  | 'currency'
  | 'date'
  | 'status'
  | 'checkbox'
  | 'percent';

export interface DynamicColumn {
  id: string;
  name: string;
  format: ColumnFormat;
  width?: number;
}

export interface DynamicRow {
  id: string;
  cells: Record<string, string | boolean>;
}

export interface DynamicTableData {
  columns: DynamicColumn[];
  rows: DynamicRow[];
}

export interface MediaAttachment {
  id: string;
  url: string;
  caption?: string;
  aspectRatio?: '16:9' | '4:3' | '1:1' | 'auto';
}

export type NodeKind =
  | 'topic'
  | 'note'
  | 'text'
  | 'table'
  | 'media'
  | 'fishbone-head'
  | 'fishbone-cat'
  | 'star-center'
  | 'lotus-core';

export interface CustomNodeAttribute {
  id: string;
  key: string;
  value: string;
}

export interface CanvasNode {
  id: string;
  parentId?: string | null;
  kind: NodeKind;
  x: number;
  y: number;
  width: number;
  title: string;
  body: string;
  titleSpans?: InlineTextSpan[];
  bodySpans?: InlineTextSpan[];
  symbols: string[];
  tags?: string[];
  customAttributes?: CustomNodeAttribute[];
  timestampStamp?: string | null;
  style: NodeTextStyle;
  bodyStyle?: NodeTextStyle;
  surfaceColor: string;
  accentColor: string;
  collapsed?: boolean;
  table?: DynamicTableData | null;
  media?: MediaAttachment | null;
  meta?: {
    templateRole?: string;
    ribDirection?: 'top' | 'bottom';
  };
}

export type ConnectorStyle = 'bezier' | 'orthogonal' | 'fishbone' | 'straight';

export interface CanvasEdge {
  id: string;
  sourceId: string;
  targetId: string;
  label?: string;
  color?: string;
  style: ConnectorStyle;
}

export interface CanvasFrame {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  collapsed?: boolean;
}

export type TemplateId =
  | 'mind-mapping'
  | 'fishbone'
  | 'tree'
  | 'star-bursting'
  | 'lotus-blossom'
  | 'timeframe';

export interface BoardDocument {
  id: string;
  title: string;
  templateId: TemplateId;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  frames?: CanvasFrame[];
  updatedAt: number;
}

export interface CollaboratorPresence {
  clientId: string;
  name: string;
  color: string;
  isOwner?: boolean;
  cursor?: { x: number; y: number } | null;
  selectedNodeId?: string | null;
  lastSeen: number;
}

export interface EncryptedEnvelope {
  encrypted: true;
  iv: string;
  ciphertext: string;
  keyFingerprint: string;
  updatedAt: number;
}

export type InteractionTool = 'select' | 'pan' | 'connect';

export type StampFormat = 'full' | 'date-time' | 'time-only' | 'iso';

export type RoomLifetimeMinutes = 30 | 60 | 120;

export const DEFAULT_ROOM_LIFETIME_MINUTES: RoomLifetimeMinutes = 120;

export const ROOM_LIFETIME_OPTIONS: {
  value: RoomLifetimeMinutes;
  label: string;
  shortLabel: string;
  isDefault?: boolean;
}[] = [
  { value: 30, label: '30 Menit', shortLabel: '30m' },
  { value: 60, label: '1 Jam', shortLabel: '1j' },
  { value: 120, label: '2 Jam', shortLabel: '2j', isDefault: true },
];

export interface RoomLifetimeInfo {
  lifetimeMinutes: RoomLifetimeMinutes;
  createdAt: number;
  expiresAt: number;
  serverNow?: number;
}

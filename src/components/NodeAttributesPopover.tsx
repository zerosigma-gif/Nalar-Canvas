import React, { useMemo, useState } from 'react';
import { Plus, Tag, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { CanvasNode, CustomNodeAttribute } from '../types/canvas';
import {
  NODE_ATTRIBUTE_KEY_SUGGESTIONS,
  NODE_TAG_PRESETS,
} from '../utils/templates';

export type NodeAttributeEditorTab = 'tags' | 'attributes';

interface NodeAttributesPopoverProps {
  node: CanvasNode;
  allNodes: CanvasNode[];
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNode>) => void;
  onClose: () => void;
}

export const NodeAttributesPopover: React.FC<NodeAttributesPopoverProps> = ({
  node,
  allNodes,
  onUpdateNode,
  onClose,
}) => {
  const activeTags = node.tags ?? [];
  const activeAttributes = node.customAttributes ?? [];

  const [activeTab, setActiveTab] = useState<NodeAttributeEditorTab>(() =>
    activeAttributes.length > 0 && activeTags.length === 0 ? 'attributes' : 'tags'
  );
  const [tagDraft, setTagDraft] = useState('');
  const [attrKeyDraft, setAttrKeyDraft] = useState('');
  const [attrValueDraft, setAttrValueDraft] = useState('');

  const boardExistingTags = useMemo(() => {
    const seen = new Map<string, string>();
    for (const n of allNodes) {
      for (const raw of n.tags ?? []) {
        const cleaned = raw.trim();
        if (!cleaned) continue;
        const lower = cleaned.toLowerCase();
        if (!seen.has(lower)) {
          seen.set(lower, cleaned);
        }
      }
    }
    return Array.from(seen.values());
  }, [allNodes]);

  const activeTagLowerSet = useMemo(
    () => new Set(activeTags.map((t) => t.toLowerCase())),
    [activeTags]
  );

  const selectedKeySuggestion = useMemo(() => {
    const trimmed = attrKeyDraft.trim().toLowerCase();
    if (!trimmed) return null;
    return (
      NODE_ATTRIBUTE_KEY_SUGGESTIONS.find(
        (s) => s.key.toLowerCase() === trimmed
      ) ?? null
    );
  }, [attrKeyDraft]);

  const handleAddTag = (rawInput?: string) => {
    const source = rawInput ?? tagDraft;
    const cleaned = source.trim().replace(/^#+/, '').trim().slice(0, 40);
    if (!cleaned) return;
    if (activeTags.length >= 24) return;
    if (activeTagLowerSet.has(cleaned.toLowerCase())) {
      if (!rawInput) setTagDraft('');
      return;
    }
    onUpdateNode(node.id, { tags: [...activeTags, cleaned] });
    if (!rawInput) setTagDraft('');
  };

  const handleToggleTag = (label: string) => {
    const lower = label.toLowerCase();
    if (activeTagLowerSet.has(lower)) {
      onUpdateNode(node.id, {
        tags: activeTags.filter((t) => t.toLowerCase() !== lower),
      });
    } else if (activeTags.length < 24) {
      onUpdateNode(node.id, { tags: [...activeTags, label.slice(0, 40)] });
    }
  };

  const handleAddAttribute = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanKey = attrKeyDraft.trim().slice(0, 48);
    const cleanVal = attrValueDraft.trim().slice(0, 160);
    if (!cleanKey || activeAttributes.length >= 20) return;

    const newAttr: CustomNodeAttribute = {
      id: `attr-${crypto.randomUUID().slice(0, 8)}`,
      key: cleanKey,
      value: cleanVal,
    };
    onUpdateNode(node.id, {
      customAttributes: [...activeAttributes, newAttr],
    });
    setAttrKeyDraft('');
    setAttrValueDraft('');
  };

  const handleUpdateAttribute = (
    attrId: string,
    patch: Partial<Pick<CustomNodeAttribute, 'key' | 'value'>>
  ) => {
    onUpdateNode(node.id, {
      customAttributes: activeAttributes.map((item) =>
        item.id === attrId
          ? {
              ...item,
              ...(patch.key !== undefined ? { key: patch.key.slice(0, 48) } : {}),
              ...(patch.value !== undefined
                ? { value: patch.value.slice(0, 160) }
                : {}),
            }
          : item
      ),
    });
  };

  const handleRemoveAttribute = (attrId: string) => {
    onUpdateNode(node.id, {
      customAttributes: activeAttributes.filter((item) => item.id !== attrId),
    });
  };

  return (
    <div
      className="w-[344px] max-w-[calc(100vw-24px)] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl p-3.5 z-50"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
            Pensifatan, Label &amp; Atribut
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {node.title || 'Node Tanpa Judul'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Tutup Panel Label dan Atribut"
          className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Mode Switch Tabs */}
      <div
        role="tablist"
        aria-label="Jenis Klasifikasi Node"
        className="grid grid-cols-2 items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg mb-3 text-[11px]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'tags'}
          onClick={() => setActiveTab('tags')}
          className={`py-1.5 px-2 rounded-md font-medium transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
            activeTab === 'tags'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Tag className="w-3 h-3 shrink-0" />
          <span>Label ({activeTags.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'attributes'}
          onClick={() => setActiveTab('attributes')}
          className={`py-1.5 px-2 rounded-md font-medium transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
            activeTab === 'attributes'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <SlidersHorizontal className="w-3 h-3 shrink-0" />
          <span>Atribut ({activeAttributes.length})</span>
        </button>
      </div>

      {activeTab === 'tags' ? (
        <div className="space-y-3 max-h-[min(22rem,calc(100dvh-260px))] overflow-y-auto pr-0.5">
          {/* Add Custom Tag Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAddTag();
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              maxLength={40}
              placeholder="Ketik label kustom (mis. Kontra, Fase 2)..."
              aria-label="Tambah Label Baru"
              className="flex-1 min-w-0 h-8 px-2.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            <button
              type="submit"
              disabled={!tagDraft.trim() || activeTags.length >= 24}
              className="h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah</span>
            </button>
          </form>

          {/* Active Tags on Node */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Label Terpasang
              </span>
              {activeTags.length > 0 && (
                <button
                  type="button"
                  onClick={() => onUpdateNode(node.id, { tags: [] })}
                  className="text-[11px] font-medium text-slate-400 hover:text-red-600 dark:hover:text-red-400 whitespace-nowrap"
                >
                  Hapus Semua
                </button>
              )}
            </div>

            {activeTags.length === 0 ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 py-2 px-2.5 rounded-lg border border-dashed border-slate-200 dark:border-slate-700">
                Belum ada label. Pilih klasifikasi cepat di bawah atau buat label sendiri.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {activeTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => handleToggleTag(tag)}
                    title={`Hapus label ${tag}`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-[11px] font-medium hover:border-red-300 hover:bg-red-50 hover:text-red-700 dark:hover:border-red-800 dark:hover:bg-red-950/40 dark:hover:text-red-300 transition-colors"
                  >
                    <span>#{tag}</span>
                    <span className="opacity-70">×</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Tags reused across board */}
          {boardExistingTags.length > 0 && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Label yang Sudah Dipakai di Kanvas
              </div>
              <div className="flex flex-wrap gap-1.5">
                {boardExistingTags.map((tag) => {
                  const selected = activeTagLowerSet.has(tag.toLowerCase());
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => handleToggleTag(tag)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors whitespace-nowrap ${
                        selected
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      #{tag}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Quick Classification Presets */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
              Saran Klasifikasi &amp; Polaritas
            </div>
            <div className="flex flex-wrap gap-1.5">
              {NODE_TAG_PRESETS.map((preset) => {
                const selected = activeTagLowerSet.has(preset.toLowerCase());
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleToggleTag(preset)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors whitespace-nowrap ${
                      selected
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {selected ? `✓ ${preset}` : `+ ${preset}`}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3 max-h-[min(22rem,calc(100dvh-260px))] overflow-y-auto pr-0.5">
          {/* Existing Custom Attributes */}
          {activeAttributes.length === 0 ? (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 py-2 px-2.5 rounded-lg border border-dashed border-slate-200 dark:border-slate-700 leading-relaxed">
              Tambahkan pasangan atribut bebas (contoh: <strong>Polaritas: Bertolak Belakang</strong>, <strong>Prioritas: Kritis</strong>, atau <strong>PIC: Tim Riset</strong>).
            </p>
          ) : (
            <div className="space-y-1.5">
              {activeAttributes.map((attr) => (
                <div
                  key={attr.id}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={attr.key}
                    maxLength={48}
                    onChange={(e) =>
                      handleUpdateAttribute(attr.id, { key: e.target.value })
                    }
                    placeholder="Nama atribut"
                    aria-label="Nama Atribut"
                    className="w-[42%] min-w-0 h-8 px-2 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <input
                    type="text"
                    value={attr.value}
                    maxLength={160}
                    onChange={(e) =>
                      handleUpdateAttribute(attr.id, { value: e.target.value })
                    }
                    placeholder="Nilai"
                    aria-label={`Nilai untuk ${attr.key || 'atribut'}`}
                    className="flex-1 min-w-0 h-8 px-2 text-[11px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => handleRemoveAttribute(attr.id)}
                    title={`Hapus atribut ${attr.key}`}
                    aria-label={`Hapus atribut ${attr.key}`}
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 shrink-0 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Add New Custom Attribute Form */}
          <form
            onSubmit={handleAddAttribute}
            className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2"
          >
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Tambah Atribut Kustom Baru
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                value={attrKeyDraft}
                maxLength={48}
                onChange={(e) => setAttrKeyDraft(e.target.value)}
                placeholder="Nama (mis. Polaritas)"
                aria-label="Nama Atribut Baru"
                className="h-8 px-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
              <input
                type="text"
                value={attrValueDraft}
                maxLength={160}
                onChange={(e) => setAttrValueDraft(e.target.value)}
                placeholder="Nilai (mis. Kontra)"
                aria-label="Nilai Atribut Baru"
                className="h-8 px-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            {selectedKeySuggestion && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[10px] text-slate-400 mr-0.5">Nilai cepat:</span>
                {selectedKeySuggestion.sampleValues.map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setAttrValueDraft(val)}
                    className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[10px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    {val}
                  </button>
                ))}
              </div>
            )}

            <button
              type="submit"
              disabled={!attrKeyDraft.trim() || activeAttributes.length >= 20}
              className="w-full h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Atribut</span>
            </button>
          </form>

          {/* Suggested Keys */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
              Contoh Nama Atribut
            </div>
            <div className="flex flex-wrap gap-1.5">
              {NODE_ATTRIBUTE_KEY_SUGGESTIONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setAttrKeyDraft(item.key);
                    if (!attrValueDraft.trim() && item.sampleValues[0]) {
                      setAttrValueDraft(item.sampleValues[0]);
                    }
                  }}
                  className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  + {item.key}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowUpRight,
  Circle,
  Download,
  Eraser,
  Highlighter,
  Minus,
  MousePointer2,
  Pen,
  Redo2,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiFetch, connectSocket } from '../lib/api';
import { useTheme } from '../lib/theme';
import { applyWhiteboardOps, type WhiteboardItem, type WhiteboardOp } from '../utils/meetupLogic';

type Tool = 'select' | 'pen' | 'highlighter' | 'eraser' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'text' | 'sticky';

interface CursorPeer {
  socketId: string;
  userName: string;
  x: number;
  y: number;
  color: string;
}

const COLORS = ['#2F3A1D', '#CFFF74', '#3B6E8C', '#C47F2A', '#B84A39', '#6B7855'];

export function WhiteboardCanvas({
  boardId,
  userName,
  notify,
  compact = false,
}: {
  boardId: string;
  userName: string;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  compact?: boolean;
}) {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [ops, setOps] = useState<WhiteboardOp[]>([]);
  const [undoneStack, setUndoneStack] = useState<WhiteboardOp[]>([]);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState('#2F3A1D');
  const [strokeSize, setStrokeSize] = useState(3);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [cursors, setCursors] = useState<Record<string, CursorPeer>>({});
  const [draft, setDraft] = useState<WhiteboardItem | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ x: 0, y: 0, px: 0, py: 0 });
  const lastCursorEmit = useRef(0);

  const items = applyWhiteboardOps(draft ? [...ops, { opId: 'draft', type: 'create', payload: draft as unknown as Record<string, unknown> }] : ops);

  // Load initial ops & connect Socket.IO room
  useEffect(() => {
    let active = true;
    let cleanupSocket: (() => void) | undefined;

    apiFetch<{ ops: Array<{ opId: string; type: WhiteboardOp['type']; payload: Record<string, unknown> }> }>(
      `/api/whiteboards/${boardId}`,
    )
      .then((res) => {
        if (!active) return;
        setOps(res.ops.map((o) => ({ opId: o.opId, type: o.type, payload: o.payload })));
      })
      .catch((err) => {
        if (active) notify(err instanceof Error ? err.message : 'Unable to load board.', 'error');
      });

    connectSocket().then((sock) => {
      if (!sock || !active) return;
      sock.emit('whiteboard:join', { boardId });

      const onOp = (incoming: WhiteboardOp) => {
        setOps((prev) => (prev.some((p) => p.opId === incoming.opId) ? prev : [...prev, incoming]));
      };

      const onCursor = (cursor: CursorPeer) => {
        setCursors((prev) => ({ ...prev, [cursor.socketId]: cursor }));
      };

      sock.on('whiteboard:op', onOp);
      sock.on('whiteboard:cursor', onCursor);

      cleanupSocket = () => {
        sock.emit('whiteboard:leave', { boardId });
        sock.off('whiteboard:op', onOp);
        sock.off('whiteboard:cursor', onCursor);
      };
    });

    return () => {
      active = false;
      cleanupSocket?.();
    };
  }, [boardId]);

  // Draw canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(300, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = isDark ? '#1D2518' : '#FAFBF8';
    ctx.fillRect(0, 0, w, h);

    // Subtle dot grid
    ctx.save();
    ctx.translate(pan.x, pan.y);
    ctx.scale(zoom, zoom);

    const step = 32;
    const startX = Math.floor(-pan.x / zoom / step) * step - step;
    const startY = Math.floor(-pan.y / zoom / step) * step - step;
    ctx.fillStyle = isDark ? '#313D27' : '#CFD7C5';
    for (let x = startX; x < startX + w / zoom + step * 3; x += step) {
      for (let y = startY; y < startY + h / zoom + step * 3; y += step) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }

    const normalizeFill = (hex?: string) => {
      if (!hex) return hex;
      const upper = hex.toUpperCase();
      if (upper === '#151A11' || upper === '#202719' || upper === '#293221' || upper === '#0D100A') {
        return '#2F3A1D';
      }
      return hex;
    };

    const adaptInk = (hex?: string) => {
      const normalized = normalizeFill(hex) || '#2F3A1D';
      const upper = normalized.toUpperCase();
      if (isDark) {
        if (upper === '#2F3A1D' || upper === '#0D100A' || upper === '#151A11' || upper === '#000000') {
          return '#EDF1E6';
        }
        return normalized;
      }
      if (upper === '#F5F6EF' || upper === '#F2F4EE' || upper === '#EDF1E6' || upper === '#FFFFFF' || upper === '#CFFF74') {
        return '#2F3A1D';
      }
      return normalized;
    };

    for (const item of items) {
      const normalizedFill = normalizeFill(item.fill);
      const rawColor = normalizeFill(item.color) || '#2F3A1D';
      const inkColor = item.kind === 'highlighter' ? rawColor : adaptInk(rawColor);
      ctx.save();
      ctx.strokeStyle = inkColor;
      ctx.fillStyle = normalizedFill || inkColor;
      ctx.lineWidth = item.size;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (item.kind === 'highlighter') {
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = Math.max(12, item.size * 4);
      }

      if ((item.kind === 'pen' || item.kind === 'highlighter') && item.points && item.points.length > 0) {
        ctx.beginPath();
        ctx.moveTo(item.points[0].x, item.points[0].y);
        for (let i = 1; i < item.points.length; i++) {
          ctx.lineTo(item.points[i].x, item.points[i].y);
        }
        ctx.stroke();
      } else if (item.kind === 'rect') {
        const rw = (item.x2 ?? item.x + 120) - item.x;
        const rh = (item.y2 ?? item.y + 80) - item.y;
        if (normalizedFill) {
          ctx.fillStyle = normalizedFill;
          ctx.fillRect(item.x, item.y, rw, rh);
        }
        ctx.strokeStyle = rawColor.toUpperCase() === '#CFFF74' ? (isDark ? '#8FA654' : '#2F3A1D') : inkColor;
        ctx.strokeRect(item.x, item.y, rw, rh);
      } else if (item.kind === 'ellipse') {
        const rx = Math.abs(((item.x2 ?? item.x + 100) - item.x) / 2);
        const ry = Math.abs(((item.y2 ?? item.y + 70) - item.y) / 2);
        const cx = item.x + ((item.x2 ?? item.x + 100) - item.x) / 2;
        const cy = item.y + ((item.y2 ?? item.y + 70) - item.y) / 2;
        ctx.beginPath();
        ctx.ellipse(cx, cy, Math.max(4, rx), Math.max(4, ry), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (item.kind === 'line' || item.kind === 'arrow') {
        const x2 = item.x2 ?? item.x + 80;
        const y2 = item.y2 ?? item.y;
        ctx.strokeStyle = inkColor;
        ctx.beginPath();
        ctx.moveTo(item.x, item.y);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        if (item.kind === 'arrow') {
          const angle = Math.atan2(y2 - item.y, x2 - item.x);
          const head = 12;
          ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
          ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
          ctx.closePath();
          ctx.fillStyle = inkColor;
          ctx.fill();
        }
      } else if (item.kind === 'text') {
        ctx.font = `600 ${Math.max(14, item.size)}px "Plus Jakarta Sans", sans-serif`;
        const upperRaw = rawColor.toUpperCase();
        ctx.fillStyle =
          upperRaw === '#F5F6EF' || upperRaw === '#F2F4EE' || upperRaw === '#EDF1E6' || upperRaw === '#CFFF74'
            ? '#EDF1E6'
            : inkColor;
        ctx.fillText(item.text || '', item.x, item.y);
      } else if (item.kind === 'sticky') {
        const rw = (item.x2 ?? item.x + 210) - item.x;
        const rh = (item.y2 ?? item.y + 120) - item.y;
        const stickyFill = normalizedFill || '#CFFF74';
        const isDarkSticky =
          stickyFill.toUpperCase() === '#2F3A1D' ||
          stickyFill.toUpperCase() === '#151A11' ||
          stickyFill.toUpperCase() === '#0D100A';
        ctx.fillStyle = stickyFill;
        ctx.beginPath();
        ctx.roundRect(item.x, item.y, rw, rh, 10);
        ctx.fill();
        ctx.strokeStyle = isDark && isDarkSticky ? 'rgba(207, 255, 116, 0.35)' : '#2F3A1D';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = isDarkSticky ? '#CFFF74' : '#2F3A1D';
        ctx.font = '500 14px "Inter", sans-serif';
        const lines = (item.text || '').split('\n');
        lines.forEach((ln, idx) => {
          ctx.fillText(ln, item.x + 14, item.y + 28 + idx * 20, rw - 24);
        });
      }
      ctx.restore();
    }

    ctx.restore();
  }, [items, zoom, pan, isDark]);

  function toBoardCoords(e: ReactPointerEvent<HTMLCanvasElement>) {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - rect.left - pan.x) / zoom),
      y: Math.round((e.clientY - rect.top - pan.y) / zoom),
    };
  }

  async function commitOp(op: WhiteboardOp) {
    setOps((prev) => [...prev, op]);
    setUndoneStack([]);
    try {
      await apiFetch(`/api/whiteboards/${boardId}/ops`, {
        method: 'POST',
        body: JSON.stringify(op),
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save stroke.', 'error');
    }
  }

  function handlePointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    const pt = toBoardCoords(e);

    if (tool === 'select') {
      setIsPanning(true);
      panStart.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
      return;
    }

    if (tool === 'eraser') {
      const hit = [...items].reverse().find((it) => {
        const dx = Math.abs(it.x - pt.x);
        const dy = Math.abs(it.y - pt.y);
        return dx < 55 && dy < 55;
      });
      if (hit) {
        void commitOp({
          opId: `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          type: 'delete',
          payload: { id: hit.id },
        });
      }
      return;
    }

    if (tool === 'text') {
      const text = window.prompt('Enter text label:');
      if (text?.trim()) {
        void commitOp({
          opId: `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          type: 'create',
          payload: {
            id: `txt-${Date.now()}`,
            kind: 'text',
            color,
            size: 16,
            x: pt.x,
            y: pt.y,
            text: text.trim(),
            author: userName,
          },
        });
      }
      return;
    }

    if (tool === 'sticky') {
      const text = window.prompt('Sticky note text:', 'Key decision');
      if (text?.trim()) {
        void commitOp({
          opId: `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          type: 'create',
          payload: {
            id: `stk-${Date.now()}`,
            kind: 'sticky',
            color: '#2F3A1D',
            fill: color === '#2F3A1D' ? '#2F3A1D' : '#CFFF74',
            size: 1,
            x: pt.x,
            y: pt.y,
            x2: pt.x + 210,
            y2: pt.y + 120,
            text: text.trim(),
            author: userName,
          },
        });
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft({
      id: `itm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: tool,
      color,
      size: strokeSize,
      x: pt.x,
      y: pt.y,
      x2: pt.x,
      y2: pt.y,
      points: tool === 'pen' || tool === 'highlighter' ? [pt] : undefined,
      author: userName,
    });
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    const pt = toBoardCoords(e);

    const now = Date.now();
    if (now - lastCursorEmit.current > 65) {
      lastCursorEmit.current = now;
      connectSocket().then((sock) => {
        sock?.emit('whiteboard:cursor', { boardId, x: pt.x, y: pt.y, color });
      });
    }

    if (isPanning) {
      setPan({
        x: panStart.current.px + (e.clientX - panStart.current.x),
        y: panStart.current.py + (e.clientY - panStart.current.y),
      });
      return;
    }

    if (!draft) return;
    if (draft.kind === 'pen' || draft.kind === 'highlighter') {
      setDraft({ ...draft, points: [...(draft.points || []), pt] });
    } else {
      setDraft({ ...draft, x2: pt.x, y2: pt.y });
    }
  }

  function handlePointerUp() {
    if (isPanning) {
      setIsPanning(false);
      return;
    }
    if (!draft) return;
    const finalized = draft;
    setDraft(null);
    void commitOp({
      opId: `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: 'create',
      payload: finalized as unknown as Record<string, unknown>,
    });
  }

  function handleUndo() {
    if (ops.length === 0) return;
    const last = ops[ops.length - 1];
    setOps((prev) => prev.slice(0, -1));
    setUndoneStack((prev) => [...prev, last]);
    if (last.type === 'create' && typeof last.payload['id'] === 'string') {
      void apiFetch(`/api/whiteboards/${boardId}/ops`, {
        method: 'POST',
        body: JSON.stringify({
          opId: `undo-${Date.now()}`,
          type: 'delete',
          payload: { id: last.payload['id'] },
        }),
      }).catch(() => {});
    }
  }

  function handleRedo() {
    if (undoneStack.length === 0) return;
    const restored = undoneStack[undoneStack.length - 1];
    setUndoneStack((prev) => prev.slice(0, -1));
    void commitOp({
      opId: `redo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: restored.type,
      payload: restored.payload,
    });
  }

  function handleExportPng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `meetup-whiteboard-${boardId.slice(0, 8)}.png`;
    a.click();
    notify('Whiteboard exported as PNG.', 'success');
  }

  const tools: Array<{ id: Tool; label: string; icon: typeof Pen }> = [
    { id: 'select', label: 'Pan', icon: MousePointer2 },
    { id: 'pen', label: 'Pen', icon: Pen },
    { id: 'highlighter', label: 'Highlight', icon: Highlighter },
    { id: 'eraser', label: 'Erase', icon: Eraser },
    { id: 'rect', label: 'Rectangle', icon: Square },
    { id: 'ellipse', label: 'Ellipse', icon: Circle },
    { id: 'line', label: 'Line', icon: Minus },
    { id: 'arrow', label: 'Arrow', icon: ArrowUpRight },
    { id: 'text', label: 'Text', icon: Type },
    { id: 'sticky', label: 'Sticky note', icon: StickyNote },
  ];

  return (
    <div className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-b border-[var(--border)]">
        <div className="flex flex-wrap items-center gap-1">
          {tools.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTool(t.id)}
                title={t.label}
                aria-label={t.label}
                aria-pressed={tool === t.id}
                className={`p-2 rounded-lg transition-colors cursor-pointer ${
                  tool === t.id
                    ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                    : 'text-[var(--fg)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)]'
                }`}
              >
                <Icon className="h-4 w-4" />
              </button>
            );
          })}
          <span className="h-5 w-px bg-[var(--border)] mx-1" aria-hidden="true" />
          <div className="flex items-center gap-1.5 px-1">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                aria-label={`Select color ${c}`}
                className={`h-5 w-5 rounded-full border cursor-pointer ${
                  color === c ? 'border-[var(--border-strong)] ring-2 ring-[var(--border-strong)]/40 scale-110' : 'border-[var(--border)]'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
          <select
            aria-label="Stroke width"
            value={strokeSize}
            onChange={(e) => setStrokeSize(Number(e.target.value))}
            className="ml-1 rounded-md border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--fg)] px-2 py-1"
          >
            <option value={2}>2px</option>
            <option value={3}>3px</option>
            <option value={5}>5px</option>
            <option value={8}>8px</option>
          </select>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleUndo}
            disabled={ops.length === 0}
            aria-label="Undo"
            className="p-2 rounded-lg text-[var(--fg)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] disabled:opacity-40 cursor-pointer"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={undoneStack.length === 0}
            aria-label="Redo"
            className="p-2 rounded-lg text-[var(--fg)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] disabled:opacity-40 cursor-pointer"
          >
            <Redo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(1))))}
            aria-label="Zoom out"
            className="p-2 rounded-lg text-[var(--fg)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="text-xs font-mono text-[var(--fg)] tabular-nums w-11 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2, Number((z + 0.1).toFixed(1))))}
            aria-label="Zoom in"
            className="p-2 rounded-lg text-[var(--fg)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              void commitOp({ opId: `clr-${Date.now()}`, type: 'clear', payload: {} });
              notify('Canvas cleared.', 'info');
            }}
            aria-label="Clear whiteboard"
            className="p-2 rounded-lg text-[var(--fg)] hover:text-[var(--danger-fg)] hover:bg-[var(--danger-bg)] cursor-pointer"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleExportPng}
            className="ml-1 inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-3 py-1.5 hover:bg-[var(--primary-btn-hover)] cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </button>
        </div>
      </div>

      {/* Interactive Canvas */}
      <div className={`relative w-full overflow-hidden bg-[var(--canvas-bg)] ${compact ? 'h-[420px]' : 'h-[560px]'}`}>
        <canvas
          ref={canvasRef}
          data-testid="meetup-whiteboard-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`w-full h-full touch-none block ${tool === 'select' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'}`}
        />

        {/* Remote Live Cursors */}
        {Object.values(cursors).map((c) => (
          <div
            key={c.socketId}
            className="pointer-events-none absolute z-10 flex items-center gap-1.5 transition-transform duration-75"
            style={{
              left: `${c.x * zoom + pan.x}px`,
              top: `${c.y * zoom + pan.y}px`,
            }}
          >
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: c.color }} />
            <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[var(--surface)] text-[var(--fg)] border border-[var(--border)]">
              {c.userName}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

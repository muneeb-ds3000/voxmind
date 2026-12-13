'use client';

import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpToLine,
  BookmarkPlus,
  ChevronRight,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eraser,
  FileCode2,
  Image as ImageIcon,
  Lock,
  Paintbrush,
  PlusCircle,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Spline,
  Trash2,
  Type,
  Unlock,
} from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { DiagramEdgeRouting, DiagramLineBendMode } from '../../../lib/api/endpoints';
import { cn } from '../../../lib/utils/cn';

export interface DiagramContextMenuState {
  kind: 'node' | 'line-node' | 'edge' | 'pane';
  screenX: number;
  screenY: number;
  flowPos: { x: number; y: number };
  targetId?: string;
}

interface DiagramContextMenuProps {
  menu: DiagramContextMenuState | null;
  locked: boolean;
  hasCopiedNode: boolean;
  bendMode: DiagramLineBendMode;
  roundedCorners?: boolean;
  edgeRouting?: DiagramEdgeRouting;
  hasWaypoints: boolean;
  onClose: () => void;
  onDelete: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPasteAtCursor: () => void;
  onDuplicate: () => void;
  onCopyAsImage: () => void;
  onCopyAsSvg: () => void;
  onToggleLock: () => void;
  onSetDefaultStyle: () => void;
  onZOrder: (op: 'front' | 'back' | 'forward' | 'backward') => void;
  onReverse: () => void;
  onAddWaypoint: () => void;
  onClearWaypoints: () => void;
  onChangeBendMode: (mode: DiagramLineBendMode) => void;
  onToggleRoundedCorners?: () => void;
  onChangeEdgeRouting?: (routing: DiagramEdgeRouting) => void;
  onEditStyle: () => void;
  onEditText: () => void;
  onAddToScratchpad: () => void;
  onSelectAll: () => void;
  onFitView: () => void;
}

function MenuItem({
  icon,
  label,
  shortcut,
  danger,
  disabled,
  active,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex w-full items-center justify-between gap-4 rounded-md px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40',
        danger
          ? 'text-coral hover:bg-coral-wash/60'
          : active
            ? 'bg-blue-wash/75 text-blue-ink'
            : 'text-ink hover:bg-paper-alt',
      )}
    >
      <span className="flex items-center gap-2">
        <span className="flex size-3.5 items-center justify-center opacity-80">
          {icon}
        </span>
        <span>{label}</span>
      </span>
      {shortcut && (
        <span className="font-mono text-[10px] text-muted">{shortcut}</span>
      )}
    </button>
  );
}

/**
 * Draw.io-inspired right-click context menu for shapes, standalone lines,
 * connected edges, and the empty canvas surface.
 */
export function DiagramContextMenu({
  menu,
  locked,
  hasCopiedNode,
  bendMode,
  roundedCorners,
  edgeRouting,
  hasWaypoints,
  onClose,
  onDelete,
  onCut,
  onCopy,
  onPasteAtCursor,
  onDuplicate,
  onCopyAsImage,
  onCopyAsSvg,
  onToggleLock,
  onSetDefaultStyle,
  onZOrder,
  onReverse,
  onAddWaypoint,
  onClearWaypoints,
  onChangeBendMode,
  onToggleRoundedCorners,
  onChangeEdgeRouting,
  onEditStyle,
  onEditText,
  onAddToScratchpad,
  onSelectAll,
  onFitView,
}: DiagramContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const subTriggerRef = useRef<HTMLDivElement>(null);
  const subMenuRef = useRef<HTMLDivElement>(null);
  const [lineSubOpen, setLineSubOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    left: number;
    top: number;
    maxHeight?: number;
  } | null>(null);
  const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null);

  const readTitleBarOffset = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
    const raw = window
      .getComputedStyle(document.documentElement)
      .getPropertyValue('--desktop-tb-h')
      .trim();
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || subMenuRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu, onClose]);

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;

    const computePosition = () => {
      const el = menuRef.current;
      if (!el) return;
      const margin = 8;
      const minTop = readTitleBarOffset() + margin;
      const availH = Math.max(120, window.innerHeight - minTop - margin);
      const rect = el.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : 224;
      const height = rect.height > 0 ? rect.height : 520;

      const left = Math.max(margin, Math.min(window.innerWidth - width - margin, menu.screenX));

      let top: number;
      if (menu.screenY + height + margin <= window.innerHeight) {
        top = Math.max(minTop, menu.screenY);
      } else if (menu.screenY - height >= minTop) {
        top = menu.screenY - height;
      } else {
        top = Math.max(minTop, window.innerHeight - height - margin);
      }

      const needsScroll = height > availH;
      setMenuPos({
        left: Math.round(left),
        top: Math.round(needsScroll ? minTop : top),
        ...(needsScroll ? { maxHeight: Math.round(availH) } : {}),
      });
    };

    computePosition();
    window.addEventListener('resize', computePosition);
    return () => window.removeEventListener('resize', computePosition);
  }, [menu, locked, hasWaypoints]);

  useLayoutEffect(() => {
    if (!lineSubOpen || !subTriggerRef.current) return;
    const triggerRect = subTriggerRef.current.getBoundingClientRect();
    const subRect = subMenuRef.current?.getBoundingClientRect();
    const subW = subRect && subRect.width > 0 ? subRect.width : 208;
    const subH = subRect && subRect.height > 0 ? subRect.height : 300;
    const margin = 8;
    const minTop = readTitleBarOffset() + margin;

    const openLeft = triggerRect.right + subW + margin > window.innerWidth;
    const rawLeft = openLeft ? triggerRect.left - subW - 4 : triggerRect.right + 4;
    const left = Math.max(margin, Math.min(window.innerWidth - subW - margin, rawLeft));
    const top = Math.max(minTop, Math.min(window.innerHeight - subH - margin, triggerRect.top));
    setSubPos({ left: Math.round(left), top: Math.round(top) });
  }, [lineSubOpen, menuPos]);

  if (!menu || typeof document === 'undefined') return null;

  const isLine = menu.kind === 'edge' || menu.kind === 'line-node';
  const menuW = 224;
  const estH =
    menu.kind === 'pane'
      ? 156
      : menu.kind === 'edge'
        ? 470
        : menu.kind === 'line-node'
          ? 650
          : 520;
  const minTopFallback = readTitleBarOffset() + 8;
  const fallbackX = Math.max(8, Math.min(window.innerWidth - menuW - 8, menu.screenX));
  const fallbackY =
    menu.screenY + estH + 8 <= window.innerHeight
      ? Math.max(minTopFallback, menu.screenY)
      : Math.max(minTopFallback, window.innerHeight - estH - 8);
  const clampedX = menuPos?.left ?? fallbackX;
  const clampedY = menuPos?.top ?? fallbackY;

  const exec = (fn: () => void) => {
    fn();
    onClose();
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Diagram context menu"
      style={{
        top: clampedY,
        left: clampedX,
        width: menuW,
        ...(menuPos?.maxHeight ? { maxHeight: menuPos.maxHeight, overflowY: 'auto' } : {}),
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[95] rounded-xl border border-line bg-card/95 p-1.5 shadow-2xl backdrop-blur-md"
    >
      {menu.kind === 'pane' ? (
        <>
          <MenuItem
            icon={<ClipboardPaste className="size-3.5" />}
            label="Paste Here"
            shortcut="Ctrl+V"
            disabled={!hasCopiedNode}
            onClick={() => exec(onPasteAtCursor)}
          />
          <MenuItem
            icon={<SlidersHorizontal className="size-3.5" />}
            label="Select All"
            shortcut="Ctrl+A"
            onClick={() => exec(onSelectAll)}
          />
          <div className="my-1 h-px bg-line/70" />
          <MenuItem
            icon={<Sparkles className="size-3.5" />}
            label="Fit Diagram to View"
            onClick={() => exec(onFitView)}
          />
        </>
      ) : (
        <>
          <MenuItem
            icon={<Trash2 className="size-3.5" />}
            label="Delete"
            shortcut="Del"
            danger
            onClick={() => exec(onDelete)}
          />
          <div className="my-1 h-px bg-line/70" />

          {menu.kind !== 'edge' && (
            <>
              <MenuItem
                icon={<Scissors className="size-3.5" />}
                label="Cut"
                shortcut="Ctrl+X"
                disabled={locked}
                onClick={() => exec(onCut)}
              />
              <MenuItem
                icon={<Copy className="size-3.5" />}
                label="Copy"
                shortcut="Ctrl+C"
                onClick={() => exec(onCopy)}
              />
              <MenuItem
                icon={<ImageIcon className="size-3.5" />}
                label="Copy as Image"
                onClick={() => exec(onCopyAsImage)}
              />
              <MenuItem
                icon={<FileCode2 className="size-3.5" />}
                label="Copy as SVG"
                onClick={() => exec(onCopyAsSvg)}
              />
              <MenuItem
                icon={<CopyPlus className="size-3.5" />}
                label="Duplicate"
                shortcut="Ctrl+D"
                onClick={() => exec(onDuplicate)}
              />
              <div className="my-1 h-px bg-line/70" />
            </>
          )}

          <MenuItem
            icon={locked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />}
            label={locked ? 'Unlock' : 'Lock / Unlock'}
            onClick={() => exec(onToggleLock)}
          />
          <MenuItem
            icon={<Paintbrush className="size-3.5" />}
            label="Set as Default Style"
            onClick={() => exec(onSetDefaultStyle)}
          />
          <div className="my-1 h-px bg-line/70" />

          <MenuItem
            icon={<ArrowUpToLine className="size-3.5" />}
            label="To Front"
            onClick={() => exec(() => onZOrder('front'))}
          />
          <MenuItem
            icon={<ArrowDownToLine className="size-3.5" />}
            label="To Back"
            onClick={() => exec(() => onZOrder('back'))}
          />
          <MenuItem label="Bring Forward" onClick={() => exec(() => onZOrder('forward'))} />
          <MenuItem label="Send Backward" onClick={() => exec(() => onZOrder('backward'))} />

          {isLine && (
            <>
              <div className="my-1 h-px bg-line/70" />
              <div
                ref={subTriggerRef}
                className="relative"
                onMouseEnter={() => setLineSubOpen(true)}
                onMouseLeave={() => setLineSubOpen(false)}
              >
                <button
                  type="button"
                  onClick={() => setLineSubOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] font-medium text-ink transition-colors hover:bg-paper-alt"
                >
                  <span className="flex items-center gap-2">
                    <Spline className="size-3.5 opacity-80" aria-hidden="true" />
                    <span>Line Behavior</span>
                  </span>
                  <ChevronRight className="size-3.5 text-muted" aria-hidden="true" />
                </button>

                {lineSubOpen && (
                  <div
                    ref={subMenuRef}
                    style={
                      subPos
                        ? { position: 'fixed', left: subPos.left, top: subPos.top }
                        : undefined
                    }
                    className={cn(
                      'z-[96] w-52 rounded-xl border border-line bg-card p-1.5 shadow-2xl',
                      !subPos && 'absolute top-0 left-full ml-1',
                    )}
                  >
                    <MenuItem
                      label="Bend Points (Polyline)"
                      active={bendMode === 'polyline'}
                      onClick={() => exec(() => onChangeBendMode('polyline'))}
                    />
                    <MenuItem
                      label="Smooth Curve (Multi)"
                      active={bendMode === 'curve'}
                      onClick={() => exec(() => onChangeBendMode('curve'))}
                    />
                    <MenuItem
                      label="Single Curve (1 Dot)"
                      active={bendMode === 'arc'}
                      onClick={() => exec(() => onChangeBendMode('arc'))}
                    />
                    {onToggleRoundedCorners && (
                      <>
                        <div className="my-1 h-px bg-line/70" />
                        <MenuItem
                          label={roundedCorners ? 'Rounded Bends (On)' : 'Round Bend Corners'}
                          active={Boolean(roundedCorners)}
                          onClick={() => exec(onToggleRoundedCorners)}
                        />
                      </>
                    )}
                    {menu.kind === 'edge' && onChangeEdgeRouting && (
                      <>
                        <div className="my-1 h-px bg-line/70" />
                        {(
                          [
                            { id: 'smoothstep', label: 'Rounded Step' },
                            { id: 'step', label: 'Sharp Step' },
                            { id: 'default', label: 'Bezier Curve' },
                            { id: 'straight', label: 'Straight Line' },
                          ] as const
                        ).map((rt) => (
                          <MenuItem
                            key={rt.id}
                            label={rt.label}
                            active={edgeRouting === rt.id}
                            onClick={() => exec(() => onChangeEdgeRouting(rt.id))}
                          />
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>

              <MenuItem
                icon={<ArrowLeftRight className="size-3.5" />}
                label="Reverse"
                onClick={() => exec(onReverse)}
              />
              <MenuItem
                icon={<PlusCircle className="size-3.5" />}
                label="Add Waypoint"
                onClick={() => exec(onAddWaypoint)}
              />
              <MenuItem
                icon={<Eraser className="size-3.5" />}
                label="Clear Waypoints"
                disabled={!hasWaypoints}
                onClick={() => exec(onClearWaypoints)}
              />
            </>
          )}

          <div className="my-1 h-px bg-line/70" />
          <MenuItem
            icon={<SlidersHorizontal className="size-3.5" />}
            label="Edit Style…"
            onClick={() => exec(onEditStyle)}
          />
          <MenuItem
            icon={<Type className="size-3.5" />}
            label="Edit Label / Text…"
            shortcut="F2"
            onClick={() => exec(onEditText)}
          />

          {menu.kind !== 'edge' && (
            <>
              <div className="my-1 h-px bg-line/70" />
              <MenuItem
                icon={<BookmarkPlus className="size-3.5" />}
                label="Add to My Shapes"
                onClick={() => exec(onAddToScratchpad)}
              />
            </>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

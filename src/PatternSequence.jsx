import { memo, useLayoutEffect, useRef, useState } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';

const SEQUENCE_DRAG_TYPE = 'application/x-ts404-sequence';

function gapAt(strip, x, y, count) {
  const boundsAt = (index) => strip.children[index].getBoundingClientRect();
  let start = 0;
  let end = count + 1; // Include the tail tile, even when it wraps onto its own row.
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (boundsAt(middle).top <= y) start = middle + 1;
    else end = middle;
  }

  let row = Math.max(0, start - 1);
  if (start > 0 && start <= count && y - boundsAt(row).bottom > boundsAt(start).top - y) {
    row = start;
  }
  const rowTop = boundsAt(row).top;
  while (row > 0 && boundsAt(row - 1).top === rowTop) row--;

  for (let index = row; index < count; index++) {
    const { left, top, width } = boundsAt(index);
    if (top !== rowTop) return { gap: index, after: true };
    if (x < left + width / 2) return { gap: index, after: false };
  }
  return { gap: count, after: boundsAt(count).top !== rowTop };
}

export default memo(function PatternSequence({
  projectVersion, playlist, patterns, selectedSlot, activeSlot, canAdd, canDuplicate,
  onSelectSlot, onAddSlot, onMoveSlot, onDuplicateSlot, onRemoveSlot, onDropFiles,
}) {
  const stripRef = useRef(null);
  const dragSource = useRef(null);
  const focusAfterEdit = useRef(false);
  const contextEdited = useRef(false);
  const [dragged, setDragged] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const tabStop = Number.isInteger(selectedSlot) && selectedSlot >= 0 && selectedSlot < playlist.length ? selectedSlot : 0;

  function slotButton(index) {
    return stripRef.current?.querySelector('[data-sequence-slot="' + index + '"]');
  }

  useLayoutEffect(() => {
    dragSource.current = null;
    focusAfterEdit.current = false;
    setDragged(null);
    setDropTarget(null);
  }, [projectVersion]);

  useLayoutEffect(() => {
    const button = stripRef.current?.querySelector('[data-sequence-slot="' + tabStop + '"]');
    if (!button) return;
    if (focusAfterEdit.current) {
      focusAfterEdit.current = false;
      button.focus({ preventScroll: true });
    }
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [playlist, tabStop]);

  function navigate(event, index) {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const trigger = event.currentTarget;
      const { left, bottom } = trigger.getBoundingClientRect();
      trigger.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: left, clientY: bottom,
      }));
      return;
    }

    let next;
    switch (event.key) {
      case 'ArrowLeft': next = Math.max(0, index - 1); break;
      case 'ArrowRight': next = Math.min(playlist.length - 1, index + 1); break;
      case 'Home': next = 0; break;
      case 'End': next = playlist.length - 1; break;
      default: return;
    }
    event.preventDefault();
    onSelectSlot(next);
    slotButton(next)?.focus();
  }

  function editAndFocus(edit) {
    focusAfterEdit.current = true;
    edit();
  }

  function editFromMenu(edit) {
    contextEdited.current = true;
    editAndFocus(edit);
  }

  function startDrag(event, source) {
    event.dataTransfer.effectAllowed = source === 'add' ? 'copy' : 'move';
    event.dataTransfer.setData(SEQUENCE_DRAG_TYPE, String(source));
    dragSource.current = source;
    setDragged(source);
  }

  function endDrag() {
    dragSource.current = null;
    setDragged(null);
    setDropTarget(null);
  }

  function sourceOf(event) {
    if (dragSource.current !== null) return dragSource.current;
    return Array.from(event.dataTransfer.types).includes('Files') ? 'files' : null;
  }

  function allowedAt(source, gap) {
    return typeof source === 'number' ? gap !== source && gap !== source + 1 : canAdd;
  }

  function dragOver(event) {
    const source = sourceOf(event);
    if (source === null) return;
    event.preventDefault();
    const target = gapAt(event.currentTarget, event.clientX, event.clientY, playlist.length);
    const allowed = allowedAt(source, target.gap);
    event.dataTransfer.dropEffect = allowed ? (typeof source === 'number' ? 'move' : 'copy') : 'none';
    const next = allowed ? target : null;
    setDropTarget((current) => current?.gap === next?.gap && current?.after === next?.after ? current : next);
  }

  function dragLeave(event) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDropTarget(null);
  }

  function drop(event) {
    const source = sourceOf(event);
    if (source === null) return;
    event.preventDefault();
    const { gap } = gapAt(event.currentTarget, event.clientX, event.clientY, playlist.length);
    endDrag();
    if (!allowedAt(source, gap)) return;

    if (source === 'files') {
      const files = Array.from(event.dataTransfer.files).filter((file) => /\.pat$/i.test(file.name));
      if (files.length) onDropFiles(files, gap);
    } else if (source === 'add') {
      editAndFocus(() => onAddSlot(gap));
    } else {
      editAndFocus(() => onMoveSlot(source, gap));
    }
  }

  return (
    <section className="pattern-sequence" aria-labelledby="pattern-sequence-title">
      <div className="sequence-header">
        <h2 id="pattern-sequence-title">Pattern sequence</h2>
      </div>

      <ol className="sequence-slots" ref={stripRef} aria-label="Pattern order"
        onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
        {playlist.map((pattern, index) => {
          const label = patterns[pattern]?.name || 'Pattern ' + (pattern + 1);
          return (
            <li key={index} className="sequence-entry"
              data-drop-before={dropTarget?.gap === index && !dropTarget.after || undefined}
              data-drop-after={dropTarget?.gap === index + 1 && dropTarget.after || undefined}
              data-dragging={dragged === index || undefined}>
              <ContextMenu.Root>
                <ContextMenu.Trigger asChild>
                  <button
                    type="button"
                    className="sequence-slot"
                    data-sequence-slot={index}
                    aria-label={'Slot ' + (index + 1) + ', ' + label}
                    aria-pressed={index === selectedSlot}
                    aria-current={index === activeSlot ? 'step' : undefined}
                    aria-keyshortcuts="Shift+F10"
                    title={label}
                    tabIndex={index === tabStop ? 0 : -1}
                    draggable={playlist.length > 1}
                    onClick={() => onSelectSlot(index)}
                    onKeyDown={(event) => navigate(event, index)}
                    onDragStart={(event) => startDrag(event, index)}
                    onDragEnd={endDrag}
                  >
                    <span className="sequence-slot-label">{label}</span>
                  </button>
                </ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Content
                    className="sequence-context-menu"
                    aria-label={'Actions for slot ' + (index + 1)}
                    onCloseAutoFocus={(event) => {
                      if (contextEdited.current) event.preventDefault();
                      contextEdited.current = false;
                    }}
                  >
                    <ContextMenu.Item className="sequence-context-item" disabled={!canDuplicate}
                      onSelect={() => editFromMenu(() => onDuplicateSlot(index))}>
                      Duplicate
                    </ContextMenu.Item>
                    <ContextMenu.Item className="sequence-context-item" disabled={index === 0}
                      onSelect={() => editFromMenu(() => onMoveSlot(index, index - 1))}>
                      Move earlier
                    </ContextMenu.Item>
                    <ContextMenu.Item className="sequence-context-item" disabled={index === playlist.length - 1}
                      onSelect={() => editFromMenu(() => onMoveSlot(index, index + 2))}>
                      Move later
                    </ContextMenu.Item>
                    <ContextMenu.Separator className="sequence-context-separator" />
                    <ContextMenu.Item className="sequence-context-item" disabled={playlist.length <= 1}
                      onSelect={() => editFromMenu(() => onRemoveSlot(index))}>
                      Remove
                    </ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            </li>
          );
        })}
        <li className="sequence-add-entry"
          data-drop-before={dropTarget?.gap === playlist.length && !dropTarget.after || undefined}
          data-dragging={dragged === 'add' || undefined}>
          <button
            type="button"
            className="sequence-add"
            aria-label="Add blank pattern"
            title="Add blank pattern"
            disabled={!canAdd}
            draggable={canAdd}
            onClick={() => editAndFocus(() => onAddSlot(playlist.length))}
            onDragStart={(event) => startDrag(event, 'add')}
            onDragEnd={endDrag}
          >
            +
          </button>
        </li>
      </ol>
    </section>
  );
});

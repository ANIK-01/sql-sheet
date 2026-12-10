import { useState } from 'react';
import type { Tab } from '../../state/store';
import { setShare } from './split';

/** The bar between the query and its results: drag to resize, double-click to split evenly. */
export function Splitter({ tab, area }: { tab: Tab; area: () => HTMLElement | null }) {
  const [dragging, setDragging] = useState(false);
  const start = (e: React.MouseEvent) => {
    const box = area()?.getBoundingClientRect();
    if (!box) return;
    e.preventDefault();
    setDragging(true);
    const move = (m: MouseEvent) => setShare(tab.id, (m.clientY - box.top) / box.height);
    const up = () => {
      setDragging(false);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing-rows');
    };
    document.body.classList.add('resizing-rows');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return (
    <div
      className={`splitter${dragging ? ' hot' : ''}`}
      role="separator"
      aria-orientation="horizontal"
      title="Drag to resize · double-click to split evenly"
      onMouseDown={start}
      onDoubleClick={() => setShare(tab.id, 0.5)}
      data-testid="splitter"
    >
      <span className="grip" />
    </div>
  );
}

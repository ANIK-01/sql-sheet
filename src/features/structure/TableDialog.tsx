import type { Tab } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { remember, setOption, setTableComment, undoField, undoOption, type Draft } from './draft';

type Opt = 'name' | 'engine' | 'collation' | 'autoIncrement';

/** The Table button: name, comment and (MySQL) engine, collation and next auto ID. */
export function TableDialog({ tab, draft, onClose }: { tab: Tab; draft: Draft; onClose: () => void }) {
  const caps = draft.base.caps;
  const field = (k: Opt, label: string, list?: string[]) => {
    const changed = draft.options[k] !== draft.baseOptions[k];
    return (
      <>
        <span className="muted small">{label}</span>
        <span className={`st-cell${changed ? ' changed' : ''}`}>
          <input
            value={draft.options[k]}
            list={list ? `tbl-${k}` : undefined}
            spellCheck={false}
            inputMode={k === 'autoIncrement' ? 'numeric' : undefined}
            onFocus={() => remember(tab.id)}
            onChange={(e) => setOption(tab.id, { [k]: k === 'autoIncrement' ? e.target.value.replace(/\D/g, '') : e.target.value })}
            data-testid={`st-opt-${k}`}
          />
          {changed && <button className="st-undo" title={`Undo: was ${draft.baseOptions[k] || 'empty'}`} onClick={() => undoOption(tab.id, k)}><Icon name="undo" /></button>}
          {list && <datalist id={`tbl-${k}`}>{list.map((x) => <option key={x} value={x} />)}</datalist>}
        </span>
      </>
    );
  };
  const commentChanged = draft.comment !== draft.base.comment;
  return (
    <Dialog title={`Table ${draft.baseOptions.name}`} onClose={onClose}>
      <div className="ix-form">
        {field('name', 'Name')}
        {draft.base.hasComments && (
          <>
            <span className="muted small">Comment</span>
            <span className={`st-cell${commentChanged ? ' changed' : ''}`}>
              <input value={draft.comment} placeholder="none" onFocus={() => remember(tab.id)} onChange={(e) => setTableComment(tab.id, e.target.value)} data-testid="st-table-comment" />
              {commentChanged && <button className="st-undo" title={`Undo: was ${draft.base.comment || 'empty'}`} onClick={() => undoField(tab.id, '', 'tableComment')}><Icon name="undo" /></button>}
            </span>
          </>
        )}
        {caps.tableOptions && (
          <>
            {field('engine', 'Engine', draft.base.options.engines)}
            {field('collation', 'Collation', draft.base.options.collations)}
            {field('autoIncrement', 'Next auto ID')}
          </>
        )}
      </div>
      <div className="dlg-actions">
        <span className="muted small">Changes wait in the bar until you click Apply.</span>
        <span className="spacer" />
        <button className="primary" onClick={onClose} data-testid="table-done">Done</button>
      </div>
    </Dialog>
  );
}

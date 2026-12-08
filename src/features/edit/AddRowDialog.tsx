import { useEffect, useMemo, useState } from 'react';
import { api, type Column } from '../../api';
import { set, toast, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { useDebounced } from '../../shared/useDebounced';
import { CalendarButton, DatePicker } from '../../shared/DatePicker';
import { check, initialField, insertRow, isNumericType, toValues, type Field } from './actions';

const placeholder = (c: Column, f: Field) => {
  if (f.mode === 'default') return c.auto ? 'Automatic' : `Default: ${c.default}`;
  if (f.mode === 'null') return 'NULL';
  if (/timestamp|datetime/i.test(c.typeName)) return '2026-12-04 11:30:00';
  if (/date/i.test(c.typeName)) return '2026-12-04';
  if (/time/i.test(c.typeName)) return '11:30:00';
  if (/bool|tinyint\(1\)/i.test(c.typeName)) return 'true / false';
  if (/json/i.test(c.typeName)) return '{"key": "value"}';
  if (isNumericType(c.typeName)) return '0';
  return '';
};

/** Columns that hold a date, and whether they also hold a time of day. */
const dateKind = (type: string): 'date' | 'datetime' | null =>
  /timestamp|datetime/i.test(type) ? 'datetime' : /date/i.test(type) ? 'date' : null;

/** A form with one field per column and the INSERT it will run, live. */
export function AddRowDialog() {
  const tabId = useApp((s) => s.addRow);
  const tab = useApp((s) => s.tabs.find((t) => t.id === tabId));
  const temp = useApp((s) => (tab ? s.sources[tab.sourceId]?.info.temporaryCopy : false));
  const [cols, setCols] = useState<Column[] | null>(null);
  const [fields, setFields] = useState<Record<string, Field>>({});
  const [sql, setSql] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [calendar, setCalendar] = useState<{ column: string; anchor: DOMRect } | null>(null);
  const close = () => set({ addRow: null });

  useEffect(() => {
    if (!tab?.table) return;
    api.edit
      .columns(tab.sourceId, tab.table)
      .then((c) => {
        setCols(c);
        setFields(Object.fromEntries(c.map((x) => [x.name, initialField(x)])));
      })
      .catch((e) => {
        toast(e instanceof Error ? e.message : String(e), true);
        close();
      });
  }, [tab?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const values = useMemo(() => (cols ? toValues(cols, fields) : []), [cols, fields]);
  const debounced = useDebounced(values, 150);
  useEffect(() => {
    if (!tab?.table || !cols) return;
    api.edit.insertSql(tab.sourceId, tab.table, debounced).then(setSql).catch(() => {});
  }, [debounced, cols]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!tab?.table) return null;
  const errors = cols ? check(cols, fields) : {};
  const put = (name: string, f: Partial<Field>) => setFields((x) => ({ ...x, [name]: { ...x[name], ...f } }));
  const submit = async () => {
    setTried(true);
    if (!cols || Object.keys(errors).length) return;
    setBusy(true);
    await insertRow(tab.id, cols, fields);
    setBusy(false);
  };

  return (
    <Dialog title={`Add row to ${tab.title}`} onClose={close} wide>
      {!cols ? (
        <p className="muted">Loading columns…</p>
      ) : (
        <>
          {temp && <p className="addrow-note">This file is open as a temporary copy. The row is added there only; export the table to keep it.</p>}
          <div className="addrow" data-testid="add-row-form">
            {cols.map((c) => {
              const f = fields[c.name] ?? initialField(c);
              const required = !c.nullable && c.default === null && !c.auto;
              const err = tried ? errors[c.name] : undefined;
              return (
                <div className="ar-row" key={c.name}>
                  <label className="ar-name" htmlFor={`ar-${c.name}`} title={c.name}>
                    {c.name}
                    {required && <span className="req" title="Required"> *</span>}
                  </label>
                  <div className={`ar-input${dateKind(c.typeName) ? ' has-cal' : ''}`}>
                    <input
                      id={`ar-${c.name}`}
                      className={f.mode !== 'value' ? 'ar-off' : undefined}
                      value={f.mode === 'value' ? f.text : ''}
                      placeholder={placeholder(c, f)}
                      onChange={(e) => put(c.name, { mode: 'value', text: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && submit()}
                      data-testid={`ar-${c.name}`}
                    />
                    {dateKind(c.typeName) && <CalendarButton onClick={(anchor) => setCalendar({ column: c.name, anchor })} />}
                    {err && <div className="ar-err">{err}</div>}
                  </div>
                  <span className="ar-type muted small" title={c.typeName}>{c.typeName}</span>
                  <span className="ar-modes">
                    {c.nullable && (
                      <button className={f.mode === 'null' ? 'on' : ''} title="Store NULL" onClick={() => put(c.name, { mode: f.mode === 'null' ? 'value' : 'null' })}>NULL</button>
                    )}
                    {(c.auto || c.default !== null) && (
                      <button className={f.mode === 'default' ? 'on' : ''} title={c.auto ? 'Let the database fill it in' : `Use the default (${c.default})`} onClick={() => put(c.name, { mode: f.mode === 'default' ? 'value' : 'default' })}>
                        {c.auto ? 'Auto' : 'Default'}
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="ar-sql-head">
            <span className="muted small">SQL preview</span>
            <span className="spacer" />
            <button className="link small" onClick={() => navigator.clipboard.writeText(sql).then(() => toast('SQL copied'))} data-testid="ar-copy">Copy SQL</button>
          </div>
          <pre className="ar-sql" data-testid="ar-sql">{sql}</pre>
          {calendar && cols && (
            <DatePicker
              value={fields[calendar.column]?.mode === 'value' ? fields[calendar.column].text : ''}
              withTime={dateKind(cols.find((c) => c.name === calendar.column)?.typeName ?? '') === 'datetime'}
              anchor={calendar.anchor}
              onPick={(v) => {
                put(calendar.column, { mode: 'value', text: v });
                setCalendar(null);
              }}
              onClose={() => setCalendar(null)}
            />
          )}
          <div className="dlg-actions">
            <span className="muted small">Ctrl+Enter inserts</span>
            <span className="spacer" />
            <button onClick={close}>Cancel</button>
            <button className="primary" onClick={submit} disabled={busy} data-testid="ar-insert">{busy ? 'Adding…' : 'Insert row'}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

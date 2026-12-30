import { open } from '@tauri-apps/plugin-dialog';
import { useMemo, useState } from 'react';
import { api, type ConnectConfig, type DriverInfo } from '../../api';
import { get, set, useApp } from '../../state/store';
import { Dialog } from '../../shared/Dialog';
import { Icon } from '../../shared/Icon';
import { pickFiles } from '../files/actions';
import { closeSource, connectSaved, refreshSaved } from '../explorer/actions';
import { PRESETS, TLS_MODES } from './presets';
import { CONN_COLORS } from '../../shared/connColor';

function blank(d: DriverInfo | undefined): ConnectConfig {
  return {
    id: '',
    name: '',
    driver: d?.id ?? 'mysql',
    host: '127.0.0.1',
    port: d?.defaultPort ?? 3306,
    user: d?.defaultUser ?? 'root',
    password: '',
    database: '',
    file: '',
    showSystem: false,
    tls: { mode: 'prefer', caFile: '' },
    ssh: { enabled: false, host: '', port: 22, user: '', auth: 'password', password: '', keyFile: '', passphrase: '' },
    color: '',
  };
}

async function pickPath(title: string, filters?: { name: string; extensions: string[] }[]) {
  const p = await open({ title, multiple: false, filters }).catch(() => null);
  return typeof p === 'string' ? p : null;
}

/** New / edit connection: server fields from the driver catalog, plus SSL and SSH sections. */
export function ConnectionDialog() {
  const state = useApp((s) => s.connDialog)!;
  const drivers = useApp((s) => s.drivers);
  const servers = drivers.filter((d) => d.kind === 'server');
  const editing = state.editing;
  const [cfg, setCfg] = useState<ConnectConfig>(() => {
    if (editing) {
      const { hasPassword: _a, hasSshSecret: _b, ...rest } = editing;
      return { ...blank(servers[0]), ...rest, tls: { ...blank(undefined).tls, ...rest.tls }, ssh: { ...blank(undefined).ssh, ...rest.ssh } };
    }
    return blank(servers.find((d) => d.id === state.driver) ?? servers[0]);
  });
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const info = useMemo(() => drivers.find((d) => d.id === cfg.driver), [drivers, cfg.driver]);
  const close = () => set({ connDialog: null });
  const up = (patch: Partial<ConnectConfig>) => setCfg((c) => ({ ...c, ...patch }));
  const upSsh = (patch: Partial<ConnectConfig['ssh']>) => setCfg((c) => ({ ...c, ssh: { ...c.ssh, ...patch } }));
  const upTls = (patch: Partial<ConnectConfig['tls']>) => setCfg((c) => ({ ...c, tls: { ...c.tls, ...patch } }));
  const keep = !!editing;

  const chooseDriver = (d: DriverInfo) => {
    const prevDefault = info?.defaultPort;
    setCfg((c) => ({
      ...c,
      driver: d.id,
      port: !c.port || c.port === prevDefault ? d.defaultPort : c.port,
      user: !c.user || c.user === info?.defaultUser ? d.defaultUser : c.user,
    }));
    setMsg(null);
  };

  const filled = (): ConnectConfig => ({
    ...cfg,
    name: cfg.name.trim() || `${info?.label.split(' ')[0] ?? cfg.driver} ${cfg.ssh.enabled ? cfg.ssh.host : cfg.host}`,
  });

  const test = async () => {
    setBusy(true);
    setMsg({ text: cfg.ssh.enabled ? 'Opening SSH tunnel and connecting…' : 'Connecting…', ok: true });
    try {
      setMsg({ text: `Connected · ${await api.connections.test(filled(), keep)}`, ok: true });
    } catch (e) {
      setMsg({ text: (e as Error).message, ok: false });
    } finally {
      setBusy(false);
    }
  };

  const saveAndConnect = async () => {
    if (!cfg.user.trim()) return setMsg({ text: 'Enter a user name.', ok: false });
    if (cfg.ssh.enabled && !cfg.ssh.host.trim()) return setMsg({ text: "Enter the SSH server's host name.", ok: false });
    if (cfg.ssh.enabled && cfg.ssh.auth === 'key' && !cfg.ssh.keyFile.trim()) return setMsg({ text: 'Choose your SSH private key file.', ok: false });
    setBusy(true);
    setMsg({ text: 'Connecting…', ok: true });
    try {
      const id = await api.connections.save(filled(), keep);
      await refreshSaved();
      const openId = get().savedToSource[id];
      if (openId) await closeSource(openId);
      close();
      await connectSaved(id);
    } catch (e) {
      setMsg({ text: (e as Error).message, ok: false });
    } finally {
      setBusy(false);
    }
  };

  const sshKeyChanged = msg && !msg.ok && msg.text.includes("key has changed");
  const pw = (has: boolean) => (editing && has ? 'unchanged' : 'empty');

  return (
    <Dialog title={editing ? 'Edit connection' : 'New connection'} onClose={close}>
      <div className="seg">
        {servers.map((d) => (
          <button key={d.id} type="button" className={cfg.driver === d.id ? 'on' : ''} onClick={() => chooseDriver(d)}>
            <Icon name={d.id === 'postgres' ? 'db' : 'server'} size={20} />
            {d.label}
          </button>
        ))}
        {!editing && (
          <button type="button" onClick={() => { close(); pickFiles(); }} title="SQLite, .sql dump, CSV or XLSX: opens offline, no server needed">
            <Icon name="file" size={20} />
            Open a file
          </button>
        )}
      </div>

      <div className="presets">
        {(PRESETS[cfg.driver] ?? []).map((p) => (
          <button key={p.label} type="button" onClick={() => up({ host: p.host, port: p.port, user: p.user, ...(p.password !== undefined ? { password: p.password } : {}), name: cfg.name || p.label.split(' / ')[0] + (cfg.driver === 'mysql' ? ' MySQL' : '') })}>
            {p.label}
          </button>
        ))}
      </div>

      <div className="fields">
        <label>Name<input value={cfg.name} placeholder={cfg.driver === 'mysql' ? 'Laragon MySQL' : 'Production Postgres'} onChange={(e) => up({ name: e.target.value })} /></label>
        <div className="field conn-color-field">
          <span>Colour</span>
          <div className="conn-swatches" role="radiogroup" aria-label="Connection colour">
            {CONN_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={(cfg.color ?? '') === c.id}
                className={`conn-swatch${(cfg.color ?? '') === c.id ? ' on' : ''}${c.id ? '' : ' none'}`}
                style={c.id ? ({ '--sw': c.hex } as React.CSSProperties) : undefined}
                title={c.hint}
                onClick={() => up({ color: c.id })}
                data-testid={`conn-color-${c.id || 'none'}`}
              />
            ))}
            <span className="muted small">{CONN_COLORS.find((c) => c.id === (cfg.color ?? ''))?.hint}</span>
          </div>
        </div>
        <label title={cfg.ssh.enabled ? 'As seen from the SSH server: usually 127.0.0.1' : ''}>
          Host{cfg.ssh.enabled ? ' (from SSH server)' : ''}
          <input value={cfg.host} onChange={(e) => up({ host: e.target.value })} />
        </label>
        <label>Port<input inputMode="numeric" value={cfg.port || ''} onChange={(e) => up({ port: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></label>
        <label>User<input value={cfg.user} onChange={(e) => up({ user: e.target.value })} /></label>
        <label>Password<input type="password" value={cfg.password} placeholder={pw(!!editing?.hasPassword)} onChange={(e) => up({ password: e.target.value })} /></label>
        <label>Database<input value={cfg.database} placeholder="optional, all databases" onChange={(e) => up({ database: e.target.value })} /></label>
      </div>
      {cfg.driver === 'mysql' && (
        <div className="checks">
          <label><input type="checkbox" checked={cfg.showSystem} onChange={(e) => up({ showSystem: e.target.checked })} /> Show system databases</label>
        </div>
      )}

      {info?.supportsTls && (
        <details className="section" open={cfg.tls.mode !== 'prefer' || !!cfg.tls.caFile}>
          <summary><Icon name="lock" /> SSL / TLS <span className="muted small">{TLS_MODES.find((m) => m.id === cfg.tls.mode)?.label.split(' (')[0]}</span><svg className="ic chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" /></svg></summary>
          <div className="inner">
            <p className="help">Cloud databases (AWS RDS, Azure, DigitalOcean, Supabase, Neon) usually need Require or Verify.</p>
            <div className="fields">
              <label>Mode
                <select value={cfg.tls.mode} onChange={(e) => upTls({ mode: e.target.value })}>
                  {TLS_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
              <label>CA certificate <span className="muted">(optional)</span>
                <span className="pick">
                  <input value={cfg.tls.caFile} placeholder="e.g. rds-global-bundle.pem" onChange={(e) => upTls({ caFile: e.target.value })} />
                  <button type="button" onClick={async () => { const p = await pickPath('Choose CA certificate', [{ name: 'Certificate', extensions: ['pem', 'crt', 'cer'] }]); if (p) upTls({ caFile: p }); }}>Browse</button>
                </span>
              </label>
            </div>
          </div>
        </details>
      )}

      {info?.supportsSsh && (
        <details className="section" open={cfg.ssh.enabled}>
          <summary><Icon name="key" /> SSH tunnel <span className="muted small">{cfg.ssh.enabled ? `on · ${cfg.ssh.user || 'user'}@${cfg.ssh.host || 'server'}` : 'off'}</span><svg className="ic chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" /></svg></summary>
          <div className="inner">
            <p className="help">For servers that don't allow direct database connections: log in to the server over SSH, then reach the database through it.</p>
            <div className="checks" style={{ marginTop: 0, marginBottom: 10 }}>
              <label><input type="checkbox" checked={cfg.ssh.enabled} onChange={(e) => upSsh({ enabled: e.target.checked })} /> Connect through SSH</label>
            </div>
            {cfg.ssh.enabled && (
              <>
                <div className="fields">
                  <label>SSH host<input value={cfg.ssh.host} placeholder="server.example.com" onChange={(e) => upSsh({ host: e.target.value })} /></label>
                  <label>SSH port<input inputMode="numeric" value={cfg.ssh.port || ''} onChange={(e) => upSsh({ port: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></label>
                  <label>SSH user<input value={cfg.ssh.user} placeholder="ubuntu" onChange={(e) => upSsh({ user: e.target.value })} /></label>
                </div>
                <div className="checks">
                  <label><input type="radio" name="sshauth" checked={cfg.ssh.auth !== 'key'} onChange={() => upSsh({ auth: 'password' })} /> Password</label>
                  <label><input type="radio" name="sshauth" checked={cfg.ssh.auth === 'key'} onChange={() => upSsh({ auth: 'key' })} /> Private key file</label>
                </div>
                <div className="fields" style={{ marginTop: 10 }}>
                  {cfg.ssh.auth === 'key' ? (
                    <>
                      <label style={{ gridColumn: '1 / -1' }}>Private key file
                        <span className="pick">
                          <input value={cfg.ssh.keyFile} placeholder="C:\Users\you\.ssh\id_ed25519" onChange={(e) => upSsh({ keyFile: e.target.value })} />
                          <button type="button" onClick={async () => { const p = await pickPath('Choose your SSH private key'); if (p) upSsh({ keyFile: p }); }}>Browse</button>
                        </span>
                      </label>
                      <label>Key passphrase<input type="password" value={cfg.ssh.passphrase} placeholder={editing?.hasSshSecret ? 'unchanged' : 'none'} onChange={(e) => upSsh({ passphrase: e.target.value })} /></label>
                    </>
                  ) : (
                    <label>SSH password<input type="password" value={cfg.ssh.password} placeholder={pw(!!editing?.hasSshSecret)} onChange={(e) => upSsh({ password: e.target.value })} /></label>
                  )}
                </div>
              </>
            )}
          </div>
        </details>
      )}

      {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`} role="status">{msg.text}</p>}
      {sshKeyChanged && (
        <button type="button" onClick={async () => { await api.connections.forgetSshHost(`${cfg.ssh.host.trim()}:${cfg.ssh.port || 22}`); setMsg({ text: 'Saved server key cleared. Test again to trust the new key.', ok: true }); }}>
          Trust the new server key
        </button>
      )}
      <div className="dlg-actions">
        <button type="button" onClick={close}>Cancel</button>
        <span className="spacer" />
        <button type="button" onClick={test} disabled={busy}>Test</button>
        <button type="button" className="primary" onClick={saveAndConnect} disabled={busy}>Save and connect</button>
      </div>
    </Dialog>
  );
}

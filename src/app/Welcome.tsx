import { set } from '../state/store';
import { Icon } from '../shared/Icon';
import { pickFiles } from '../features/files/actions';

export function Welcome() {
  return (
    <section className="welcome">
      <img className="logo" src="/logo.svg" alt="SQL Sheet logo" width={72} height={72} />
      <h1>Open data as a sheet</h1>
      <p className="lead">Connect to MySQL or PostgreSQL on your computer or a remote server (SSL and SSH tunnel supported), or open a file. Files open offline, with no database needed.</p>
      <div className="cards">
        <button className="card" onClick={() => set({ connDialog: { driver: 'mysql' } })}>
          <Icon name="server" size={20} /><b>MySQL / MariaDB</b><span>XAMPP, Laragon, WAMP, remote or cloud</span>
        </button>
        <button className="card" onClick={() => set({ connDialog: { driver: 'postgres' } })}>
          <Icon name="db" size={20} /><b>PostgreSQL</b><span>Local, remote, cloud or via SSH</span>
        </button>
        <button className="card" onClick={pickFiles}>
          <Icon name="folder" size={20} /><b>Open a file</b><span>.db .sqlite .sqlite3 · .sql dump · .csv · .xlsx</span>
        </button>
      </div>
      <p className="hint">You can also drop files anywhere in this window.</p>
    </section>
  );
}

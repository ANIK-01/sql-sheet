// One-click settings for common setups, per driver id.
export interface Preset {
  label: string;
  host: string;
  port: number;
  user: string;
  password?: string;
}

export const PRESETS: Record<string, Preset[]> = {
  mysql: [
    { label: 'XAMPP / Laragon / WAMP', host: '127.0.0.1', port: 3306, user: 'root', password: '' },
    { label: 'MAMP', host: '127.0.0.1', port: 8889, user: 'root', password: 'root' },
    { label: 'Docker', host: '127.0.0.1', port: 3306, user: 'root' },
  ],
  postgres: [
    { label: 'Local PostgreSQL', host: '127.0.0.1', port: 5432, user: 'postgres' },
    { label: 'Laragon PostgreSQL', host: '127.0.0.1', port: 5432, user: 'postgres', password: '' },
  ],
};

export const TLS_MODES = [
  { id: 'prefer', label: 'Prefer (use SSL if the server offers it)' },
  { id: 'disable', label: 'Off' },
  { id: 'require', label: 'Require (encrypted, certificate not checked)' },
  { id: 'verify-ca', label: 'Verify CA (check the certificate authority)' },
  { id: 'verify-full', label: 'Verify full (CA and host name)' },
];

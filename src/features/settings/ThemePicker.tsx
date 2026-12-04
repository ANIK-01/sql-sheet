import { useApp } from '../../state/store';
import { Icon } from '../../shared/Icon';
import { saveSettings } from './theme';

export function ThemePicker() {
  const theme = useApp((s) => s.settings.theme);
  return (
    <label className="theme-pick" title="Theme">
      <Icon name="theme" />
      <select aria-label="Theme" value={theme} data-testid="theme" onChange={(e) => saveSettings({ theme: e.target.value as typeof theme })}>
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}

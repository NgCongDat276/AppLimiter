import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import type { NotificationAdapter } from '../core/types.js';

const execFileAsync = promisify(execFile);

/**
 * Registered Windows PowerShell AppUserModelID.
 * Using a registered Windows AppId ensures Toast Notifications reliably display
 * in Windows 10/11 Notification Center without requiring a Start Menu shortcut.
 */
const WINDOWS_TOAST_APP_ID =
  '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

export type SendNotificationFn = (title: string, message: string) => Promise<void>;

export interface NotificationServiceOptions {
  /** Custom delivery function (for unit testing). */
  sendFn?: SendNotificationFn;
  /** Disable notifications entirely when false. Defaults to true. */
  enabled?: boolean;
}

/**
 * Escape XML special characters so arbitrary text cannot break Toast XML.
 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Escape a string for safe embedding inside a PowerShell single-quoted literal.
 */
export function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * Build a PowerShell script that displays a native Windows 10/11 Toast Notification
 * using WinRT APIs without any external npm dependencies.
 */
export function buildWindowsToastScript(title: string, message: string): string {
  const xml =
    `<toast><visual><binding template="ToastGeneric">` +
    `<text>${escapeXml(title)}</text>` +
    `<text>${escapeXml(message)}</text>` +
    `</binding></visual></toast>`;

  const safeXml = escapePowerShellSingleQuoted(xml);
  const safeAppId = escapePowerShellSingleQuoted(WINDOWS_TOAST_APP_ID);

  return [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
    `$xml.LoadXml('${safeXml}')`,
    '$toast = New-Object Windows.UI.Notifications.ToastNotification $xml',
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${safeAppId}').Show($toast)`,
  ].join('; ');
}

export class NotificationService implements NotificationAdapter {
  private sendFn: SendNotificationFn;
  private enabled: boolean;

  constructor(options?: NotificationServiceOptions) {
    this.sendFn = options?.sendFn ?? NotificationService.defaultSendWindowsToast;
    this.enabled = options?.enabled ?? true;
  }

  public static async defaultSendWindowsToast(title: string, message: string): Promise<void> {
    if (os.platform() !== 'win32') {
      return;
    }

    const script = buildWindowsToastScript(title, message);
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 10_000 }
    );
  }

  public async notify(title: string, message: string): Promise<void> {
    if (!this.enabled) {
      return;
    }
    await this.sendFn(title, message);
  }
}

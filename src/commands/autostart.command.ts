import { AutostartService, TASK_NAME } from '../services/autostart.service.js';

export function handleAutostartCommand(action?: 'enable' | 'disable' | 'status'): void {
  const service = new AutostartService();

  if (!service.isWindows()) {
    console.error('✗ Autostart via Windows Task Scheduler is only supported on Windows.');
    process.exit(1);
  }

  const act = action ?? 'status';

  if (act === 'enable') {
    const res = service.enable();
    if (res.success) {
      console.log(`✓ ${res.message}`);
      console.log(`  Launcher: ${service.getVbsLauncherPath()}`);
      console.log('  The monitor will automatically run silently in the background when you log into Windows.');
    } else {
      console.error(`✗ ${res.message}`);
      process.exit(1);
    }
  } else if (act === 'disable') {
    const res = service.disable();
    if (res.success) {
      console.log(`✓ ${res.message}`);
    } else {
      console.error(`✗ ${res.message}`);
      process.exit(1);
    }
  } else if (act === 'status') {
    const status = service.getStatus();
    console.log('');
    console.log('AppLimiter Autostart Configuration');
    console.log('---------------------------------');
    console.log(`Task Name:    ${TASK_NAME}`);
    console.log(`Status:       ${status.enabled ? 'ENABLED (starts automatically on logon)' : 'DISABLED'}`);
    if (status.details) {
      console.log(`Method:       ${status.details}`);
    }
    console.log(`VBS Launcher: ${service.getVbsLauncherPath()}`);
    console.log(`CMD Launcher: ${service.getCmdLauncherPath()}`);
    console.log('');
    if (status.enabled && !status.details?.includes('Administrator / Highest')) {
      console.log('Note: Current autostart is running with Standard User privileges.');
      console.log('To allow closing games/apps running as Administrator (e.g. FC Online),');
      console.log('open PowerShell as Administrator and run: app-limit autostart enable');
      console.log('');
    }
    console.log('Use "app-limit autostart enable" or "app-limit autostart disable" to change.');
    console.log('');
  } else {
    console.error(`✗ Unknown autostart action: "${action}". Valid actions are: enable, disable, status.`);
    process.exit(1);
  }
}

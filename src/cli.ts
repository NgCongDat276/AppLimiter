#!/usr/bin/env node
import { Command } from 'commander';
import { handleAddCommand } from './commands/add.command.js';
import { handleListCommand } from './commands/list.command.js';
import { handleRemoveCommand } from './commands/remove.command.js';
import { handleStatusCommand } from './commands/status.command.js';
import { handleStartCommand } from './commands/start.command.js';
import { handleUpdateCommand } from './commands/update.command.js';
import { handleStopCommand } from './commands/stop.command.js';
import { handleMonitorStatusCommand } from './commands/monitor-status.command.js';
import { handleAutostartCommand } from './commands/autostart.command.js';
import { handleLogsCommand } from './commands/logs.command.js';

const program = new Command();

program
  .name('app-limit')
  .description('Windows CLI tool to monitor and limit application usage time')
  .version('1.0.0');

program
  .command('add <processName>')
  .description('Add an application to monitor with usage and lock limits')
  .requiredOption('--limit <duration>', 'Max allowed runtime in a cycle (e.g. 1h, 45m, 1h30m)')
  .requiredOption('--lock <duration>', 'Lock duration once limit is exceeded (e.g. 4h, 30m)')
  .action((processName, options) => {
    handleAddCommand(processName, options);
  });

program
  .command('list')
  .description('List all configured applications')
  .action(() => {
    handleListCommand();
  });

program
  .command('status [processName]')
  .description('Show current usage and lock status of applications')
  .action((processName) => {
    handleStatusCommand(processName);
  });

program
  .command('update <processName>')
  .description('Update usage limit, lock duration, or enabled state of an application')
  .option('--limit <duration>', 'New max allowed runtime in a cycle (e.g. 45m, 2h)')
  .option('--lock <duration>', 'New lock duration once limit is exceeded (e.g. 2h, 30m)')
  .option('--enable', 'Enable monitoring for this application')
  .option('--disable', 'Disable monitoring for this application without removing it')
  .action((processName, options) => {
    handleUpdateCommand(processName, options);
  });

program
  .command('enable <processName>')
  .description('Enable monitoring for an application')
  .action((processName) => {
    handleUpdateCommand(processName, { enable: true });
  });

program
  .command('disable <processName>')
  .description('Disable monitoring for an application')
  .action((processName) => {
    handleUpdateCommand(processName, { disable: true });
  });

program
  .command('remove <processName>')
  .description('Remove an application from monitoring')
  .action((processName) => {
    handleRemoveCommand(processName);
  });

program
  .command('start')
  .description('Start the monitoring loop (foreground or background)')
  .option('-b, --background', 'Run monitor detached in the background')
  .action((options) => {
    handleStartCommand(options);
  });

program
  .command('stop')
  .description('Stop the currently running monitor instance')
  .action(() => {
    handleStopCommand();
  });

program
  .command('monitor-status')
  .description('Check whether the monitor service is currently running')
  .action(() => {
    handleMonitorStatusCommand();
  });

program
  .command('autostart [action]')
  .description('Manage Windows Task Scheduler autostart on logon (enable, disable, status)')
  .action((action) => {
    handleAutostartCommand(action);
  });

program
  .command('logs')
  .description('View monitor logs in a git-log-style pager (Space: next page, q: quit)')
  .option('-n, --lines <number>', 'Limit the number of recent log lines to display')
  .option('-l, --level <level>', 'Filter logs by level (INFO, WARN, ERROR)')
  .option('--oldest', 'Show oldest log entries first (chronological order)')
  .option('--no-pager', 'Print logs directly without interactive paging')
  .action(async (options) => {
    await handleLogsCommand(options);
  });

program.parse(process.argv);

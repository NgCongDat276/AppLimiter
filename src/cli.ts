#!/usr/bin/env node
import { Command } from 'commander';
import { handleAddCommand } from './commands/add.command.js';
import { handleListCommand } from './commands/list.command.js';
import { handleRemoveCommand } from './commands/remove.command.js';
import { handleStatusCommand } from './commands/status.command.js';
import { handleStartCommand } from './commands/start.command.js';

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
  .command('remove <processName>')
  .description('Remove an application from monitoring')
  .action((processName) => {
    handleRemoveCommand(processName);
  });

program
  .command('status [processName]')
  .description('Show current usage and lock status of applications')
  .action((processName) => {
    handleStatusCommand(processName);
  });

program
  .command('start')
  .description('Start the monitoring loop in foreground')
  .action(() => {
    handleStartCommand();
  });

program.parse(process.argv);

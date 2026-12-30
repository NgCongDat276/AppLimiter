import readline from 'node:readline';

export interface PagerOptions {
  pageSize?: number;
  input?: NodeJS.ReadStream;
  output?: NodeJS.WriteStream;
}

/**
 * Wrap lines so each rendered row fits within the terminal width.
 */
export function wrapLinesForTerminal(lines: string[], columns: number): string[] {
  if (columns <= 1) {
    return lines;
  }

  const maxWidth = columns;
  const wrapped: string[] = [];

  for (const line of lines) {
    // Strip ANSI escape codes when measuring visible length
    const visible = line.replace(/\x1b\[[0-9;]*m/g, '');
    if (visible.length <= maxWidth) {
      wrapped.push(line);
      continue;
    }

    // If line has no ANSI codes, chunk cleanly; otherwise push as-is to avoid breaking escape sequences
    if (visible.length === line.length) {
      for (let i = 0; i < line.length; i += maxWidth) {
        wrapped.push(line.slice(i, i + maxWidth));
      }
    } else {
      wrapped.push(line);
    }
  }

  return wrapped;
}

/**
 * Display lines in a git-log-style interactive pager (Space for next page, q to quit).
 * Falls back to direct output when not running in an interactive TTY or when content fits in one screen.
 */
export async function paginateLines(lines: string[], options: PagerOptions = {}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  if (lines.length === 0) {
    return;
  }

  const columns = output.columns || 80;
  const rows = output.rows || 24;
  const pageSize = Math.max(5, options.pageSize ?? rows - 1);
  const renderedLines = wrapLinesForTerminal(lines, columns);

  if (!output.isTTY || !input.isTTY || renderedLines.length <= pageSize) {
    output.write(lines.join('\n') + '\n');
    return;
  }

  let offset = 0;
  const maxOffset = Math.max(0, renderedLines.length - pageSize);

  const render = (): void => {
    const slice = renderedLines.slice(offset, offset + pageSize);
    const startLine = offset + 1;
    const endLine = Math.min(offset + pageSize, renderedLines.length);
    const atEnd = offset >= maxOffset;

    const statusText = atEnd
      ? ` (END) Lines ${startLine}-${endLine}/${renderedLines.length} | b: prev, ↑/↓: scroll, q: quit `
      : ` Lines ${startLine}-${endLine}/${renderedLines.length} | Space: next page, b: prev, ↑/↓: scroll, q: quit `;

    output.write('\x1b[2J\x1b[H');
    output.write(slice.join('\n'));
    if (slice.length < pageSize) {
      output.write('\n'.repeat(pageSize - slice.length));
    }
    output.write(`\n\x1b[7m${statusText.slice(0, columns - 1)}\x1b[0m`);
  };

  readline.emitKeypressEvents(input);
  const wasRaw = input.isRaw;
  input.setRawMode(true);
  input.resume();

  return new Promise<void>((resolve) => {
    const cleanup = (): void => {
      input.removeListener('keypress', onKeypress);
      if (input.isTTY) {
        input.setRawMode(Boolean(wasRaw));
      }
      input.pause();
      output.write('\r\x1b[K\n');
    };

    const onKeypress = (_str: string, key: readline.Key): void => {
      if (!key) {
        return;
      }

      if (key.name === 'q' || key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        cleanup();
        resolve();
        return;
      }

      if (key.name === 'space' || key.name === 'pagedown' || key.name === 'f') {
        offset = Math.min(maxOffset, offset + pageSize);
        render();
        return;
      }

      if (key.name === 'b' || key.name === 'pageup') {
        offset = Math.max(0, offset - pageSize);
        render();
        return;
      }

      if (key.name === 'down' || key.name === 'return' || key.name === 'j') {
        offset = Math.min(maxOffset, offset + 1);
        render();
        return;
      }

      if (key.name === 'up' || key.name === 'k') {
        offset = Math.max(0, offset - 1);
        render();
        return;
      }

      if (key.name === 'g' && !key.shift) {
        offset = 0;
        render();
        return;
      }

      if ((key.name === 'g' && key.shift) || key.name === 'end') {
        offset = maxOffset;
        render();
        return;
      }

      if (key.name === 'home') {
        offset = 0;
        render();
      }
    };

    input.on('keypress', onKeypress);
    render();
  });
}

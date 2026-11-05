import { describe, it, expect } from 'vitest';
import { parseDuration, formatDuration } from '../src/core/duration.js';

describe('parseDuration', () => {
  it('parses hours correctly', () => {
    expect(parseDuration('1h')).toBe(3600);
    expect(parseDuration('4h')).toBe(14400);
  });

  it('parses minutes correctly', () => {
    expect(parseDuration('15m')).toBe(900);
    expect(parseDuration('45m')).toBe(2700);
  });

  it('parses seconds correctly', () => {
    expect(parseDuration('10s')).toBe(10);
    expect(parseDuration('30s')).toBe(30);
  });

  it('parses composite durations (hours + minutes + seconds)', () => {
    expect(parseDuration('1h30m')).toBe(5400);
    expect(parseDuration('2h15m')).toBe(8100);
    expect(parseDuration('1h15m30s')).toBe(4530);
    expect(parseDuration('20m10s')).toBe(1210);
  });

  it('handles case-insensitivity and whitespace', () => {
    expect(parseDuration('  1H30M  ')).toBe(5400);
    expect(parseDuration('45M')).toBe(2700);
  });

  it('throws on zero or non-positive durations', () => {
    expect(() => parseDuration('0s')).toThrow('greater than 0');
    expect(() => parseDuration('0m')).toThrow('greater than 0');
    expect(() => parseDuration('0h')).toThrow('greater than 0');
  });

  it('throws on invalid formats', () => {
    expect(() => parseDuration('')).toThrow();
    expect(() => parseDuration('   ')).toThrow();
    expect(() => parseDuration('abc')).toThrow('Invalid duration format');
    expect(() => parseDuration('100')).toThrow('Invalid duration format');
    expect(() => parseDuration('-1h')).toThrow('Invalid duration format');
    expect(() => parseDuration('1hour')).toThrow('Invalid duration format');
  });
});

describe('formatDuration', () => {
  it('formats hours and minutes', () => {
    expect(formatDuration(3600)).toBe('1h');
    expect(formatDuration(5400)).toBe('1h 30m');
    expect(formatDuration(1800)).toBe('30m');
  });

  it('formats seconds when under an hour', () => {
    expect(formatDuration(45)).toBe('45s');
    expect(formatDuration(90)).toBe('1m 30s');
  });

  it('formats 0 seconds', () => {
    expect(formatDuration(0)).toBe('0m');
  });
});

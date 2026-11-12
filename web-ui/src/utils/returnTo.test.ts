import { describe, expect, it } from 'vitest';

import { loginPathFor, safeReturnTo } from './returnTo';

describe('safeReturnTo (same rules as the gateway)', () => {
  it.each([
    ['/connect/consent?request=abc', '/connect/consent?request=abc'],
    ['/home', '/home'],
    ['/a/../permissions#grid', '/permissions#grid'],
  ])('accepts %s', (value, expected) => {
    expect(safeReturnTo(value)).toBe(expected);
  });

  it.each([
    ['an absolute URL', 'https://evil.example/'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash after the slash', '/\\evil.example'],
    ['two backslashes', '\\\\evil.example'],
    ['a tab between the slashes', '/\t/evil.example'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['no leading slash', 'evil.example'],
    ['dot segments that collapse to //', '/.//evil.example'],
    ['an empty string', ''],
  ])('rejects %s', (_name, value) => {
    expect(safeReturnTo(value)).toBeUndefined();
  });

  it('rejects non-strings', () => {
    expect(safeReturnTo(null)).toBeUndefined();
    expect(safeReturnTo(undefined)).toBeUndefined();
  });
});

describe('loginPathFor', () => {
  it('carries a safe path as ?returnTo', () => {
    expect(loginPathFor('/connect/consent?request=abc')).toBe(
      '/dashboard?returnTo=%2Fconnect%2Fconsent%3Frequest%3Dabc',
    );
  });

  it('drops an unsafe one', () => {
    expect(loginPathFor('//evil.example')).toBe('/dashboard');
  });
});

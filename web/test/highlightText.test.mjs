import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { highlightSegments } from '../src/lib/highlightText.js';

describe('highlightSegments', () => {
  it('keeps markup as text and marks only the match', () => {
    const payload = '<img src=x onerror="alert(1)"> hello';
    const parts = highlightSegments(payload, 'hello');
    assert.equal(parts.map(p => p.text).join(''), payload);
    assert.equal(parts.some(p => p.text.includes('<img') && p.match), false);
    const hit = parts.find(p => p.match);
    assert.equal(hit.text, 'hello');
  });

  it('matches case-insensitively without dropping the original characters', () => {
    const parts = highlightSegments('Hello HELLO', 'hello');
    assert.deepEqual(parts.map(p => p.text), ['Hello', ' ', 'HELLO']);
    assert.deepEqual(parts.map(p => p.match), [true, false, true]);
  });
});

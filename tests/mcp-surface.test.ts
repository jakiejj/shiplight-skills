/**
 * The skills describe only what the Shiplight MCP server does. Its `act` performs
 * deterministic actions only (no model-driven `verify`, no JavaScript, no viewport
 * change), the report upload tool is gone, `new_session` takes `record_evidence` only
 * under `browser_options`. Fails when skill
 * text sends an agent to one of those again.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { markdownFiles } from './harness/markdown-files.ts';

const skill = path.resolve(import.meta.dirname, '../shiplight');

/**
 * Matched with `matchAll`, which needs the `g` flag and runs on a copy, so the shared
 * patterns keep `lastIndex` at 0 across files.
 */
const REMOVED: Array<[string, RegExp]> = [
  ['the removed report upload tool', /upload_html_report/g],
  ['an act verify action', /\bverify actions?\b/gi],
  ['JavaScript run through act', /JavaScript (?:via|with|using) `act`|`act` (?:with|to run) JavaScript/gi],
  ['resizing the viewport through act', /`act` to resize/gi],
  // new_session strips a top-level record_evidence, so every mention says
  // `browser_options.record_evidence` or sits in a `browser_options: { … }` object.
  [
    'record_evidence outside browser_options',
    /(?<!browser_options\.)(?<!browser_options["']?\??\s*:\s*\{(?:[^{}]|\{[^{}]*\})*)\brecord_evidence\b/g,
  ],
];

describe('skills and the MCP tool surface', () => {
  it('never point agents at a removed MCP feature', () => {
    const hits = markdownFiles(skill).flatMap((file) => {
      // Collapsed whitespace, so a phrase wrapped across lines still matches.
      const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ');
      return REMOVED.flatMap(([what, pattern]) =>
        [...text.matchAll(pattern)].map((m) => `${path.relative(skill, file)}: ${what}: "${m[0]}"`),
      );
    });
    assert.deepEqual(hits, []);
  });

  it('flags record_evidence only where new_session would strip it, whichever way keys are quoted', () => {
    const [, pattern] = REMOVED.find(([what]) => what === 'record_evidence outside browser_options')!;
    const hitCount = (text: string) => [...text.matchAll(pattern)].length;

    for (const correct of [
      'browser_options.record_evidence: true',
      'new_session({ starting_url, browser_options: { headless: true, record_evidence: true } })',
      'browser_options: { viewport: { width: 390, height: 844 }, record_evidence: true }',
      '{ "starting_url": "https://example.com", "browser_options": { "record_evidence": true } }',
      '{"browser_options":{"headless":true,"record_evidence":true}}',
      "new_session({ 'browser_options': { 'record_evidence': true } })",
      'new_session({ starting_url, browser_options?: { viewport?, record_evidence? } })',
    ]) {
      assert.equal(hitCount(correct), 0, correct);
    }
    for (const stripped of [
      'new_session({ record_evidence: true })',
      'start it with record_evidence: true',
      'new_session({ browser_options: { headless: true }, record_evidence: true })',
      '{ "starting_url": "https://example.com", "record_evidence": true }',
      '{ "browser_options": { "headless": true }, "record_evidence": true }',
      "new_session({ 'record_evidence': true })",
      'new_session({ browser_options?: { headless? }, record_evidence? })',
    ]) {
      assert.equal(hitCount(stripped), 1, stripped);
    }
  });
});

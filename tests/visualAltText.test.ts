import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { generateVisualAltText } from '../server/ai/visualAltText';
import type { AltTextChatModel } from '../server/ai/visualAltText';

/**
 * Phase 3 contract pins for the visual alt-text generator:
 *   - No image refs in the message → no chat call, returns null.
 *   - At least one `![alt](src)` reference → exactly one call to
 *     `chatModel.generate`, with a system message requesting alt-text-style
 *     prose and a user message that has the image markdown rewritten to
 *     `[image]` placeholders.
 *   - Empty / whitespace output from the chat model → null (graceful fallback).
 *   - Output longer than 500 chars is truncated to 500.
 *   - If `chatModel.generate` throws, returns null silently (callers fall back
 *     to text-only narration).
 */

interface StubCall {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  opts?: { temperature?: number; signal?: AbortSignal };
}

function makeStub(overrides: Partial<{
  output: string | (() => string);
  record: StubCall[];
}>): AltTextChatModel {
  const calls: StubCall[] = overrides.record ?? [];
  return {
    generate: async (messages, opts) => {
      calls.push({ messages, opts });
      if (overrides.output instanceof Function) return overrides.output();
      return overrides.output ?? 'a generic alt-text paragraph';
    },
  };
}

test('generateVisualAltText: no image markdown → null (no chat call)', async () => {
  const calls: StubCall[] = [];
  const model = makeStub({ record: calls });
  const out = await generateVisualAltText('Just plain prose, no visuals.', model);
  assertStrict.equal(out, null);
  assertStrict.equal(calls.length, 0);
});

test('generateVisualAltText: empty / non-string content → null', async () => {
  const calls: StubCall[] = [];
  const model = makeStub({ record: calls });
  assertStrict.equal(await generateVisualAltText('', model), null);
  // Force a non-string payload to exercise the typeof guard.
  assertStrict.equal(
    await generateVisualAltText(undefined as unknown as string, model),
    null,
  );
  assertStrict.equal(calls.length, 0);
});

test('generateVisualAltText: image refs trigger one chat call with rewritten user content', async () => {
  const calls: StubCall[] = [];
  const model = makeStub({
    record: calls,
    output: 'A bar chart of disease incidence over time.',
  });
  const content =
    'Look at this figure: ![incidence over time](chart.png). It shows ' +
    'a clear upward trend.\n\nAnd here: ![legend](legend.png).';
  const out = await generateVisualAltText(content, model);
  assertStrict.equal(out, 'A bar chart of disease incidence over time.');
  assertStrict.equal(calls.length, 1);

  const call = calls[0];
  assertStrict.equal(call.messages.length, 2);
  assertStrict.equal(call.messages[0].role, 'system');
  assertStrict.match(call.messages[0].content, /alt-text/i);
  assertStrict.equal(call.messages[1].role, 'user');
  // Image markdown must be rewritten to [image] placeholders.
  assertStrict.doesNotMatch(call.messages[1].content, /!\[[^\]]*\]\([^)]+\)/);
  assertStrict.match(call.messages[1].content, /\[image\]/);
  // Surrounding prose is preserved.
  assertStrict.match(call.messages[1].content, /clear upward trend/);
  assertStrict.match(call.messages[1].content, /\[image\]/);
  // Deterministic temperature for reproducible alt-text.
  assertStrict.equal(call.opts?.temperature, 0.2);
});

test('generateVisualAltText: empty / whitespace model output → null', async () => {
  const calls: StubCall[] = [];
  const model = makeStub({ record: calls, output: '   \n  ' });
  const out = await generateVisualAltText('![x](y.png) hello', model);
  assertStrict.equal(out, null);
  assertStrict.equal(calls.length, 1);
});

test('generateVisualAltText: output longer than 500 chars is truncated', async () => {
  const model = makeStub({ output: 'a'.repeat(1000) });
  const out = await generateVisualAltText('![x](y.png) hello', model);
  assertStrict.ok(out);
  assertStrict.equal(out!.length, 500);
});

test('generateVisualAltText: chat model throws → null (silent fallback)', async () => {
  const failing: AltTextChatModel = {
    generate: async () => {
      throw new Error('upstream timeout');
    },
  };
  const out = await generateVisualAltText('![x](y.png) hello', failing);
  assertStrict.equal(out, null);
});

test('generateVisualAltText: model returning only whitespace → null', async () => {
  const model = makeStub({ output: '' });
  const out = await generateVisualAltText('![x](y.png) hello', model);
  assertStrict.equal(out, null);
});
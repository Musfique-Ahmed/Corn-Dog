import test from 'node:test';
import assert from 'node:assert/strict';
import { optionLetter } from '../server/practice/service';

const OPTIONS = ['A. Preload', 'B. Afterload', 'C. A wave'];

test('an answer names its option as a letter, a labelled option or its text', () => {
  assert.equal(optionLetter('b', OPTIONS), 'B');
  assert.equal(optionLetter('B. Afterload', OPTIONS), 'B');
  assert.equal(optionLetter(' afterload ', OPTIONS), 'B');
});

test('text that merely starts with a letter is not taken for a label', () => {
  assert.equal(optionLetter('A wave', OPTIONS), 'C');
  assert.equal(optionLetter('Something else', OPTIONS), null);
  assert.equal(optionLetter(3, OPTIONS), null);
});

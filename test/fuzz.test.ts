import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { attachShared, createShared } from '../dist/index.js';

const asJson = (value: unknown) => JSON.parse(JSON.stringify(value));

test('any JSON value comes back as JSON would give it', () => {
  fc.assert(
    fc.property(fc.jsonValue(), (value) => {
      const shared = createShared<unknown>(value);
      assert.deepEqual(shared.get(), asJson(value));
      assert.deepEqual(attachShared(shared.buffer).get(), asJson(value));
    }),
    { numRuns: 500 }
  );
});

test('any text comes back the same, broken surrogate pairs included', () => {
  fc.assert(
    fc.property(fc.string({ unit: 'binary' }), fc.string({ unit: 'grapheme' }), (odd, text) => {
      const shared = createShared({ odd, text });
      assert.deepEqual(shared.get(), asJson({ odd, text }));
    }),
    { numRuns: 500 }
  );
});

test('after any run of sets and updates through two handles, both show the last value', () => {
  const step = fc.record({
    handle: fc.constantFrom(0, 1),
    how: fc.constantFrom('set', 'return', 'in place', 'nothing', 'throw'),
    value: fc.jsonValue(),
    size: fc.integer({ min: 0, max: 3000 }),
  });
  fc.assert(
    fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
      const first = createShared<unknown>({ value: null, padding: '' }, { maxBytes: 64 * 1024 });
      const handles = [first, attachShared<unknown>(first.buffer)];
      let expected: unknown = { value: null, padding: '' };
      let version = 0;
      for (const { handle, how, value, size } of steps) {
        const shared = handles[handle] ?? first;
        const next = { value, padding: 'p'.repeat(size) };
        if (how === 'set') shared.set(next);
        if (how === 'return') shared.update(() => next);
        if (how === 'in place') {
          shared.update((data) => {
            Object.assign(data as object, next);
          });
        }
        if (how === 'nothing') shared.update(() => undefined);
        if (how === 'throw') {
          assert.throws(() =>
            shared.update((data) => {
              Object.assign(data as object, next);
              throw new Error('no');
            })
          );
        }
        if (how !== 'nothing' && how !== 'throw' && JSON.stringify(asJson(next)) !== JSON.stringify(expected)) {
          expected = asJson(next);
          version += 1;
        }
        for (const each of handles) {
          assert.deepEqual(each.get(), expected);
          assert.equal(each.version, version);
        }
      }
    }),
    { numRuns: 300 }
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { attachShared, createShared } from '../dist/index.js';

test('holds a value and gives it back', () => {
  const shared = createShared({ count: 0, tags: ['a'], nested: { on: true, nothing: null } });
  assert.deepEqual(shared.get(), { count: 0, tags: ['a'], nested: { on: true, nothing: null } });
  assert.equal(shared.version, 0);
  assert.ok(shared.buffer instanceof SharedArrayBuffer);
});

test('set replaces the value and update changes it, in place or by returning a new one', () => {
  const shared = createShared({ count: 0 });
  shared.set({ count: 5 });
  assert.deepEqual(shared.get(), { count: 5 });
  shared.update((data) => {
    data.count += 1;
  });
  assert.deepEqual(shared.get(), { count: 6 });
  shared.update((data) => ({ count: data.count * 2 }));
  assert.deepEqual(shared.get(), { count: 12 });
  assert.equal(shared.version, 3);
});

test('a second handle on the same buffer sees every change', () => {
  const first = createShared<{ count: number }>({ count: 0 });
  const second = attachShared<{ count: number }>(first.buffer);
  first.set({ count: 1 });
  assert.deepEqual(second.get(), { count: 1 });
  second.update((data) => ({ count: data.count + 1 }));
  assert.deepEqual(first.get(), { count: 2 });
  assert.equal(first.version, second.version);
});

test('any JSON value works at the top: arrays, strings, numbers, null', () => {
  for (const value of [[1, 'two', null], 'text', 42, -0.5, true, null, {}, []]) {
    const shared = createShared<unknown>(value);
    assert.deepEqual(shared.get(), value);
    shared.set([value, value]);
    assert.deepEqual(shared.get(), [value, value]);
  }
});

test('emojis and every other kind of text survive', () => {
  const text = 'héllo 🦫👨‍👩‍👧 Одеса 日本 \u0000 \ud83d "quoted" \\ \n';
  const shared = createShared({ text });
  assert.equal(shared.get().text, text);
  // 4 bytes for the capybara in UTF-8
  assert.equal(createShared('🦫').byteLength, 6);
});

test('the value is stored as JSON: a Date comes back as text and undefined fields go away', () => {
  const shared = createShared<unknown>({ at: new Date(0), gone: undefined, kept: 1 });
  assert.deepEqual(shared.get(), { at: '1970-01-01T00:00:00.000Z', kept: 1 });
  shared.set({ at: new Date(1000), gone: undefined });
  assert.deepEqual(shared.get(), { at: '1970-01-01T00:00:01.000Z' });
});

test('a value that is not JSON is refused and the old one stays', () => {
  const shared = createShared<unknown>({ fine: true });
  assert.throws(() => shared.set(undefined), TypeError);
  assert.throws(() => shared.set(() => 1), TypeError);
  assert.throws(() => shared.set({ big: 10n }), TypeError);
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.throws(() => shared.set(loop), TypeError);
  assert.throws(() => createShared(undefined), TypeError);
  assert.deepEqual(shared.get(), { fine: true });
  assert.equal(shared.version, 0);
  // and the lock is free again
  shared.set({ fine: false });
  assert.deepEqual(shared.get(), { fine: false });
});

test('the version grows only when the stored value really changes', () => {
  const shared = createShared({ count: 1 });
  shared.set({ count: 1 });
  shared.update(() => undefined);
  shared.update((data) => ({ ...data }));
  assert.equal(shared.version, 0);
  shared.set({ count: 2 });
  assert.equal(shared.version, 1);
});

test('get gives the same parsed object until the value changes', () => {
  const first = createShared({ list: [1, 2, 3] });
  const second = attachShared<{ list: number[] }>(first.buffer);
  const before = second.get();
  assert.equal(second.get(), before);
  first.update((data) => {
    data.list.push(4);
  });
  assert.notEqual(second.get(), before);
  assert.deepEqual(second.get().list, [1, 2, 3, 4]);
});

test('memory grows with the value, up to maxBytes', () => {
  const shared = createShared({ text: '' }, { maxBytes: 1024 * 1024 });
  const reader = attachShared<{ text: string }>(shared.buffer);
  assert.equal(shared.buffer.byteLength, 1024);
  shared.set({ text: 'x'.repeat(5000) });
  assert.ok(shared.buffer.byteLength >= 5000 && shared.buffer.byteLength < 20000);
  assert.equal(reader.get().text.length, 5000);
  shared.set({ text: 'y'.repeat(500_000) });
  assert.equal(reader.get().text, 'y'.repeat(500_000));
  assert.ok(shared.buffer.byteLength <= 1024 * 1024);
  // memory does not shrink, the value does
  shared.set({ text: 'small' });
  assert.equal(reader.get().text, 'small');
  assert.equal(shared.byteLength, 16);
});

test('a value above half of maxBytes is refused and the old one stays', () => {
  const shared = createShared({ text: 'kept' }, { maxBytes: 4096 });
  assert.throws(() => shared.set({ text: 'x'.repeat(5000) }), RangeError);
  assert.throws(
    () =>
      shared.update((data) => {
        data.text = 'z'.repeat(5000);
      }),
    RangeError
  );
  assert.deepEqual(shared.get(), { text: 'kept' });
  // exactly at the limit: 32 bytes of header, then room for the old value and the new one, 2032 bytes each;
  // 11 bytes of JSON go around the text
  shared.set({ text: 'x'.repeat(2032 - 11) });
  assert.equal(shared.buffer.byteLength, 4096);
  assert.throws(() => shared.set({ text: 'x'.repeat(2032 - 10) }), RangeError);
  // and again at the limit, now that the old value is as large as can be
  shared.set({ text: 'y'.repeat(2032 - 11) });
  assert.equal(shared.get().text, 'y'.repeat(2032 - 11));
  shared.set({ text: 'z'.repeat(2032 - 11) });
  assert.equal(shared.get().text, 'z'.repeat(2032 - 11));
  assert.throws(() => createShared('x'.repeat(100), { maxBytes: 64 }), RangeError);
  assert.throws(() => createShared(1, { maxBytes: 10 }), RangeError);
  assert.throws(() => createShared(1, { maxBytes: 100.5 }), RangeError);
});

test('an engine that cannot grow shared memory gets all of it at once', () => {
  const Real = globalThis.SharedArrayBuffer;
  // An older engine ignores the second argument.
  class Fixed extends Real {
    constructor(length: number) {
      super(length);
    }
  }
  globalThis.SharedArrayBuffer = Fixed as typeof SharedArrayBuffer;
  try {
    const shared = createShared({ text: '' }, { maxBytes: 8192 });
    assert.equal(shared.buffer.byteLength, 8192);
    shared.set({ text: 'x'.repeat(4000) });
    assert.equal(shared.get().text.length, 4000);
    shared.set({ text: 'y'.repeat(4000) });
    assert.equal(shared.get().text, 'y'.repeat(4000));
    assert.throws(() => shared.set({ text: 'x'.repeat(5000) }), RangeError);
  } finally {
    globalThis.SharedArrayBuffer = Real;
  }
});

test('when a change throws, the value stays and the lock is free', () => {
  const shared = createShared({ count: 1 });
  assert.throws(
    () =>
      shared.update((data) => {
        data.count = 99;
        throw new Error('no');
      }),
    /no/
  );
  assert.deepEqual(shared.get(), { count: 1 });
  shared.update((data) => ({ count: data.count + 1 }));
  assert.deepEqual(shared.get(), { count: 2 });
});

test('update inside update of the same object is an error, not a freeze', () => {
  const shared = createShared({ count: 1 });
  assert.throws(
    () =>
      shared.update(() => {
        shared.set({ count: 2 });
      }),
    /in the middle of a change/
  );
  assert.deepEqual(shared.get(), { count: 1 });
  // reading inside is fine
  shared.update((data) => ({ count: data.count + shared.get().count }));
  assert.deepEqual(shared.get(), { count: 2 });
});

test('updateAsync changes the value, waits its turn and takes async changes', async () => {
  const shared = createShared({ log: [] as number[] });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await Promise.all(
    [1, 2, 3, 4, 5].map((n) =>
      shared.updateAsync(async (data) => {
        const seen = data.log.length;
        await sleep(5 - n);
        // nobody else got in while this one slept
        assert.equal(shared.get().log.length, seen);
        data.log.push(n);
      })
    )
  );
  assert.deepEqual(shared.get().log, [1, 2, 3, 4, 5]);
  await assert.rejects(
    shared.updateAsync(async () => {
      throw new Error('no');
    }),
    /no/
  );
  await shared.updateAsync(() => ({ log: [] }));
  assert.deepEqual(shared.get(), { log: [] });
});

test('update is refused while an updateAsync of the same thread holds the lock', async () => {
  const shared = createShared({ count: 0 });
  await shared.updateAsync(async (data) => {
    assert.throws(() => shared.set({ count: 5 }), /in the middle of a change/);
    data.count = 1;
  });
  assert.deepEqual(shared.get(), { count: 1 });
});

test('attachShared refuses anything that createShared did not make', () => {
  assert.throws(() => attachShared(new SharedArrayBuffer(64)), TypeError);
  assert.throws(() => attachShared(new SharedArrayBuffer(4)), TypeError);
  assert.throws(() => attachShared(new ArrayBuffer(64) as unknown as SharedArrayBuffer), TypeError);
  assert.throws(() => attachShared({} as SharedArrayBuffer), TypeError);
  assert.throws(() => attachShared(null as unknown as SharedArrayBuffer), TypeError);
});

test('without SharedArrayBuffer the error says why', () => {
  const Real = globalThis.SharedArrayBuffer;
  // @ts-expect-error a page without cross-origin isolation
  delete globalThis.SharedArrayBuffer;
  try {
    assert.throws(() => createShared(1), /cross-origin isolation/);
  } finally {
    globalThis.SharedArrayBuffer = Real;
  }
});

test('a change works on its own copy: what it does to the data and then drops never shows up', () => {
  const first = createShared<Record<string, unknown>>({ count: 1, other: false });
  const second = attachShared<Record<string, unknown>>(first.buffer);
  // changes the data in place, then returns a value equal to the stored one
  first.update((data) => {
    data.count = 99;
    return { count: 1, other: false };
  });
  assert.deepEqual(first.get(), { count: 1, other: false });
  first.update((data) => {
    data.other = true;
  });
  assert.deepEqual(second.get(), { count: 1, other: true });
  assert.deepEqual(first.get(), { count: 1, other: true });

  // a Date that reads the same as the stored text does not stay in this handle
  const dated = createShared<Record<string, unknown>>({ at: '1970-01-01T00:00:00.000Z' });
  dated.update((data) => {
    data.at = new Date(0);
    data.extra = undefined;
  });
  assert.equal(dated.get().at, '1970-01-01T00:00:00.000Z');
  assert.equal('extra' in dated.get(), false);
  assert.equal(dated.version, 0);
});

test('a second handle of the same thread cannot walk into the lock either', async () => {
  const first = createShared({ count: 1 });
  const second = attachShared<{ count: number }>(first.buffer);
  assert.throws(
    () =>
      first.update(() => {
        second.set({ count: 2 });
      }),
    /in the middle of a change/
  );
  await first.updateAsync(async () => {
    assert.throws(() => second.update(() => ({ count: 3 })), /in the middle of a change/);
  });
  assert.deepEqual(second.get(), { count: 1 });
  second.set({ count: 4 });
  assert.deepEqual(first.get(), { count: 4 });
});

test('while an updateAsync is in the middle of its change, reads give the stored value', async () => {
  const shared = createShared({ count: 1 });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const changing = shared.updateAsync(async (data) => {
    data.count = 50;
    await gate;
    throw new Error('no');
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(shared.get(), { count: 1 });
  release();
  await assert.rejects(changing, /no/);
  assert.deepEqual(shared.get(), { count: 1 });
});

test('a named function that returns nothing is a valid change', async () => {
  const shared = createShared({ count: 1 });
  function add(data: { count: number }): void {
    data.count += 1;
  }
  async function addLater(data: { count: number }): Promise<void> {
    data.count += 1;
  }
  shared.update(add);
  await shared.updateAsync(add);
  await shared.updateAsync(addLater);
  assert.deepEqual(shared.get(), { count: 4 });
});

test('what get returns is frozen at every depth, and a change still gets a value it can edit', () => {
  const shared = createShared({ count: 1, list: [{ name: 'a' }], inner: { deep: { on: true } } });
  const value = shared.get();
  assert.ok(Object.isFrozen(value));
  assert.ok(Object.isFrozen(value.list));
  assert.ok(Object.isFrozen(value.list[0]));
  assert.ok(Object.isFrozen(value.inner.deep));
  assert.throws(() => {
    // @ts-expect-error the type is read-only too
    value.count = 2;
  }, TypeError);
  assert.throws(() => {
    // @ts-expect-error
    value.list.push({ name: 'b' });
  }, TypeError);
  assert.throws(() => {
    // @ts-expect-error
    value.inner.deep.on = false;
  }, TypeError);
  assert.deepEqual(shared.get(), { count: 1, list: [{ name: 'a' }], inner: { deep: { on: true } } });

  shared.update((data) => {
    assert.equal(Object.isFrozen(data), false);
    data.count = 2;
    data.list.push({ name: 'b' });
    data.inner.deep.on = false;
  });
  assert.deepEqual(shared.get(), { count: 2, list: [{ name: 'a' }, { name: 'b' }], inner: { deep: { on: false } } });
  assert.ok(Object.isFrozen(shared.get().list[1]));
});

test('any run of sizes up to half of maxBytes fits, and a reader sees each value whole', () => {
  // room for 1000 bytes of JSON, twice
  const shared = createShared('', { maxBytes: 32 + 2000 });
  const reader = attachShared<string>(shared.buffer);
  // sizes that send the new text before the old one, right after it and into the second half
  const sizes = [300, 400, 350, 998, 998, 1, 998, 500, 499, 2, 700, 300, 301, 600, 100, 100, 900, 50, 950];
  for (const [index, size] of sizes.entries()) {
    const text = String.fromCharCode(97 + (index % 26)).repeat(size);
    shared.set(text);
    assert.equal(reader.get(), text);
  }
  assert.throws(() => shared.set('x'.repeat(999)), RangeError);
  assert.ok(shared.buffer.byteLength <= 2032);
});

test('a handle has an owner number: the one given or one of its own', () => {
  const first = createShared(0, { owner: 0 });
  const second = attachShared(first.buffer, { owner: 7 });
  const third = attachShared(first.buffer);
  const fourth = attachShared(first.buffer);
  assert.equal(first.owner, 0);
  assert.equal(second.owner, 7);
  assert.ok(third.owner >= 2 ** 29 && fourth.owner >= 2 ** 29 && third.owner !== fourth.owner);
  for (const owner of [-1, 1.5, 2 ** 29, Number.NaN, '1']) {
    assert.throws(() => attachShared(first.buffer, { owner: owner as number }), RangeError);
    assert.throws(() => createShared(0, { owner: owner as number }), RangeError);
    assert.throws(() => first.release(owner as number), RangeError);
  }
});

test('release does nothing when the owner does not hold the lock, and refuses the handle itself', () => {
  const shared = createShared({ count: 1 }, { owner: 1 });
  assert.equal(shared.release(2), false);
  assert.throws(() => shared.release(1), /another thread/);
  shared.update((data) => {
    // this handle holds the lock now; owner 2 still does not
    assert.equal(shared.release(2), false);
    data.count += 1;
  });
  assert.deepEqual(shared.get(), { count: 2 });
});

// A thread killed in the middle of a change, as its cells would stand. `stage` is how far it got.
const killed = (stage: 'locked' | 'written' | 'switching' | 'switched') => {
  const shared = createShared({ count: 1 }, { owner: 1, maxBytes: 4096 });
  const cells = new Int32Array(shared.buffer, 0, 8);
  const bytes = new Uint8Array(shared.buffer, 32);
  const next = new TextEncoder().encode('{"count":2}');
  cells[0] = (5 + 1) << 1; // owner 5 took the lock
  if (stage !== 'locked') {
    bytes.set(next, 500);
    cells[5] = 500;
    cells[6] = next.length;
  }
  if (stage === 'switching' || stage === 'switched') cells[1] += 1;
  if (stage === 'switched') cells[4] = 500;
  return shared;
};

for (const [stage, value] of [
  ['locked', 1],
  ['written', 1],
  ['switching', 2],
  ['switched', 2],
] as const) {
  test(`a thread killed in a change (${stage}): reads go on, release frees the lock, the value is whole`, async () => {
    const shared = killed(stage);
    const other = attachShared<{ count: number }>(shared.buffer, { owner: 2 });
    // nobody waits for the dead thread to read
    assert.deepEqual(shared.get(), { count: value });
    assert.deepEqual(other.get(), { count: value });
    assert.equal(shared.version, value - 1);
    let done = false;
    const waiting = other.updateAsync((data) => {
      done = true;
      data.count += 10;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(done, false);

    assert.equal(shared.release(4), false);
    assert.equal(shared.release(5), true);
    await waiting;
    assert.equal(shared.release(5), false);
    assert.deepEqual(shared.get(), { count: value + 10 });
    assert.equal(shared.version, value);
    shared.update((data) => {
      data.count += 100;
    });
    assert.deepEqual(other.get(), { count: value + 110 });
  });
}

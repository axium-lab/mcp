import { describe, expect, it } from 'vitest';

import { SseParser, type SseEvent } from '../../src/protocol/sse.js';

/** Feeds the pieces to a new parser and returns every event they produce. */
function parse(...pieces: string[]): SseEvent[] {
  const parser = new SseParser();
  return pieces.flatMap((piece) => parser.feed(piece));
}

const message = (data: string): SseEvent => ({ event: 'message', data });

describe('SseParser — events', () => {
  it('reads one event', () => {
    expect(parse('data: {"jsonrpc":"2.0"}\n\n')).toEqual([message('{"jsonrpc":"2.0"}')]);
  });

  it('reads several events in one piece, in order', () => {
    expect(parse('data: one\n\ndata: two\n\ndata: three\n\n')).toEqual([message('one'), message('two'), message('three')]);
  });

  it('joins the data lines of an event with a line feed', () => {
    expect(parse('data: {\ndata:   "a": 1\ndata: }\n\n')).toEqual([message('{\n  "a": 1\n}')]);
  });

  it('names the event when the server does', () => {
    expect(parse('event: endpoint\ndata: /messages\n\n')).toEqual([{ event: 'endpoint', data: '/messages' }]);
  });

  it('goes back to "message" for the event after a named one', () => {
    expect(parse('event: custom\ndata: one\n\ndata: two\n\n')).toEqual([{ event: 'custom', data: 'one' }, message('two')]);
  });

  it('drops an event that has no data', () => {
    expect(parse('event: ping\n\ndata: real\n\n')).toEqual([message('real')]);
  });

  it('does not let a dropped event name the next one', () => {
    expect(parse('event: ping\n\ndata: real\n\n')[0]?.event).toBe('message');
  });

  it('ignores blank lines between events', () => {
    expect(parse('\n\n\ndata: one\n\n\n\ndata: two\n\n')).toEqual([message('one'), message('two')]);
  });

  it('keeps an event with empty data lines', () => {
    expect(parse('data\n\n')).toEqual([message('')]);
    expect(parse('data:\ndata:\n\n')).toEqual([message('\n')]);
  });
});

describe('SseParser — fields', () => {
  it('removes one space after the colon, and only one', () => {
    expect(parse('data:tight\n\n')).toEqual([message('tight')]);
    expect(parse('data:  two spaces\n\n')).toEqual([message(' two spaces')]);
  });

  it('keeps colons inside the value', () => {
    expect(parse('data: {"a":"b:c"}\n\n')).toEqual([message('{"a":"b:c"}')]);
  });

  it('ignores comments, which servers send to keep the connection open', () => {
    expect(parse(':\n: keep-alive\ndata: one\n:between\n\n')).toEqual([message('one')]);
  });

  it('ignores id, retry and fields it does not know', () => {
    expect(parse('id: 7\nretry: 1000\nwhatever: x\ndata: one\n\n')).toEqual([message('one')]);
  });

  it('treats field names as case-sensitive', () => {
    expect(parse('Data: nope\n\n')).toEqual([]);
  });

  it('skips a byte order mark at the very start, and nowhere else', () => {
    expect(parse('﻿data: one\n\n')).toEqual([message('one')]);
    expect(parse('data: one\n\n', '﻿data: two\n\n')).toEqual([message('one')]);
  });
});

describe('SseParser — line endings', () => {
  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
    ['CR', '\r'],
  ])('accepts %s', (_label, eol) => {
    expect(parse(`data: one${eol}data: two${eol}${eol}data: three${eol}${eol}`)).toEqual([message('one\ntwo'), message('three')]);
  });

  it('accepts a mix of them', () => {
    expect(parse('data: one\r\ndata: two\r\rdata: three\n\r\n')).toEqual([message('one\ntwo'), message('three')]);
  });

  it('counts a CRLF split between two pieces as one line break', () => {
    expect(parse('data: one\r', '\ndata: two\r', '\n\r', '\n')).toEqual([message('one\ntwo')]);
  });

  it('counts a CR followed by a line as a line break, not half of a CRLF', () => {
    expect(parse('data: one\r', 'data: two\r', '\r')).toEqual([message('one\ntwo')]);
  });
});

describe('SseParser — pieces', () => {
  const stream = ': hello\r\nevent: custom\ndata: {"a":\ndata: 1}\r\n\r\ndata: 世界 🚀\n\nid: 3\rdata: last\r\r';
  const whole = parse(stream);

  it('reads the reference stream', () => {
    expect(whole).toEqual([{ event: 'custom', data: '{"a":\n1}' }, message('世界 🚀'), message('last')]);
  });

  it('gives the same events wherever the stream is cut in two', () => {
    for (let cut = 0; cut <= stream.length; cut++) {
      expect(parse(stream.slice(0, cut), stream.slice(cut)), `cut at ${cut}`).toEqual(whole);
    }
  });

  it('gives the same events fed one character at a time', () => {
    expect(parse(...stream)).toEqual(whole);
  });

  it('returns nothing for an empty piece, and is not disturbed by one', () => {
    expect(parse('', 'data: one', '', '\n', '', '\n')).toEqual([message('one')]);
  });

  it('holds an event back until the blank line that ends it arrives', () => {
    const parser = new SseParser();

    expect(parser.feed('data: one\n')).toEqual([]);
    expect(parser.feed('\n')).toEqual([message('one')]);
  });

  it('never emits an event the stream left unfinished', () => {
    expect(parse('data: one\n\ndata: cut off\n')).toEqual([message('one')]);
    expect(parse('data: one\n\ndata: cut o')).toEqual([message('one')]);
  });

  it('stays fast when one long line arrives in many small pieces', () => {
    const parser = new SseParser();
    const piece = 'x'.repeat(1024);

    const started = performance.now();
    parser.feed('data: ');
    for (let count = 0; count < 16 * 1024; count++) parser.feed(piece);
    const events = parser.feed('\n\n');

    expect(performance.now() - started).toBeLessThan(2_000);
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toHaveLength(16 * 1024 * 1024);
  });
});

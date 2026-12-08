// A server may answer a request with a stream of Server-Sent Events instead of one JSON
// body: notifications first, the response last. This reads that stream.
//
// It follows the parsing rules of the HTML standard ("Server-sent events", section 9.2.6),
// minus what this package has no use for: `id` and `retry` exist to resume a broken stream,
// and MCP streams cannot be resumed.

export interface SseEvent {
  /** `message` unless the server named the event. MCP messages are `message` events. */
  event: string;
  data: string;
}

const LF = 10;
const CR = 13;

/**
 * Turns the text of an event stream, fed in whatever pieces the network delivers, into
 * events. It holds on to an unfinished line or event until the rest arrives.
 *
 * It keeps no limit of its own: whoever reads the response bounds its size, and with it
 * the most this can hold.
 */
export class SseParser {
  /** The pieces of the line being read. Joined once, when the line ends. */
  private line: string[] = [];
  /** The `data` lines of the event being read. */
  private data: string[] = [];
  private event = '';
  /** The previous piece ended in CR: a LF opening the next one belongs to the same line break. */
  private afterCr = false;
  private started = false;

  /** Returns the events that `text` completes, in order. */
  feed(text: string): SseEvent[] {
    const events: SseEvent[] = [];
    let from = 0;

    if (!this.started && text !== '') {
      this.started = true;
      if (text.charCodeAt(0) === 0xfeff) from = 1;
    }
    if (this.afterCr && text !== '') {
      this.afterCr = false;
      if (text.charCodeAt(from) === LF) from += 1;
    }

    for (let index = from; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code !== LF && code !== CR) continue;

      this.line.push(text.slice(from, index));
      this.endLine(events);

      if (code === CR) {
        if (index + 1 === text.length) this.afterCr = true;
        else if (text.charCodeAt(index + 1) === LF) index += 1;
      }
      from = index + 1;
    }

    if (from < text.length) this.line.push(text.slice(from));
    return events;
  }

  private endLine(events: SseEvent[]): void {
    const line = this.line.length === 1 ? (this.line[0] as string) : this.line.join('');
    this.line = [];

    // A blank line ends the event. One without data is dropped: a named keep-alive, say.
    if (line === '') {
      if (this.data.length > 0) events.push({ event: this.event || 'message', data: this.data.join('\n') });
      this.data = [];
      this.event = '';
      return;
    }

    // A comment. Servers send these to keep the connection open.
    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') this.data.push(value);
    else if (field === 'event') this.event = value;
  }
}

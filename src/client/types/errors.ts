/**
 * Why a call got no result.
 *
 * `message` is for logs. It can name hosts and quote whatever the server said, so it is not
 * meant for a model or an end user: `toCallToolResult` gives those a fixed sentence.
 */
export type ClientError =
  /** No complete answer within `timeoutMs`. */
  | { kind: 'timeout'; message: string }
  /** The server could not be reached, or the connection broke. */
  | { kind: 'network'; message: string }
  /** The caller's `signal` cancelled the call. */
  | { kind: 'aborted'; message: string }
  /** `approveUrl` refused the URL or a redirect, or the URL cannot be used at all. */
  | { kind: 'url_not_approved'; message: string }
  /** The `headers` function threw or returned something that is not a set of headers. */
  | { kind: 'headers_failed'; message: string }
  /** The answer is bigger than `maxResponseBytes`. */
  | { kind: 'too_large'; message: string; limit: number }
  /** The server asks for credentials (401) or for more permissions (403). */
  | {
      kind: 'unauthorized';
      message: string;
      status: 401 | 403;
      /** Where the server says its authorization metadata is. The start of OAuth discovery. */
      resourceMetadata?: string;
      /** The scopes the server says the request needs, separated by spaces. */
      scope?: string;
      /** The OAuth error the server names, such as `invalid_token` or `insufficient_scope`. */
      challenge?: string;
    }
  /** Any other HTTP status that is not an MCP answer. */
  | { kind: 'http'; message: string; status: number }
  /** The server answered something that is not valid MCP. */
  | { kind: 'protocol'; message: string }
  /** The server does not speak the protocol version it was asked in. */
  | { kind: 'version_unsupported'; message: string; supported: string[] }
  /**
   * The server understood the request and answered with an error of its own. `status` is
   * the HTTP status the error came with: most servers send 200, some a 4xx or 5xx.
   */
  | { kind: 'rpc'; message: string; code: number; status: number; data?: unknown };

export type ClientErrorKind = ClientError['kind'];

/** What every client method resolves to. Expected failures are returned, never thrown. */
export type ClientResult<T> =
  | { ok: true; value: T; timing: { ms: number } }
  | { ok: false; error: ClientError; timing: { ms: number } };

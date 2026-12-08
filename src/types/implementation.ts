/** An icon a client may show next to a server or a tool. */
export interface Icon {
  /** An `https:` or `data:` URI. */
  src: string;
  mimeType?: string;
  /** Each one `WxH` (`48x48`) or `any`. */
  sizes?: string[];
  theme?: 'light' | 'dark';
}

/** The name and version a client or a server introduces itself with. */
export interface Implementation {
  name: string;
  version: string;
  /** Display name; `name` is the fallback. */
  title?: string;
  description?: string;
  websiteUrl?: string;
  icons?: Icon[];
}

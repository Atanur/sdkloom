// Shared types of `sdkloom compare`: a public method as found by the heuristic extractors.
// Imported by: every file in surface/ and commands/compare.ts.

/** One public method or function: `owner` is the class, type or interface name ("" for a free function). */
export interface Method {
  readonly owner: string;
  readonly name: string;
  /** Parameters without the receiver (self, this, ctx, CancellationToken). */
  readonly params: number;
  readonly file: string;
}

export interface SourceFile {
  /** Path relative to the SDK root, "/"-separated. */
  readonly path: string;
  readonly text: string;
}

export type Extractor = (files: readonly SourceFile[]) => Method[];

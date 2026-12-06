// `code` spans in short texts become <code>; everything else stays text. Used by components that render data strings.

export interface InlinePart {
  readonly text: string;
  readonly code: boolean;
}

export const inlineParts = (text: string): InlinePart[] => text.split("`").map((piece, index) => ({ text: piece, code: index % 2 === 1 }));

export type FenceState = {
  inFence: boolean;
  fenceChar: "`" | "~" | null;
  fenceLen: number;
};

export function createFenceState(): FenceState {
  return { inFence: false, fenceChar: null, fenceLen: 0 };
}

function fenceMatch(line: string): { char: "`" | "~"; len: number } | null {
  const m = line.match(/^(`{3,}|~{3,})/);
  if (!m || !m[1]) {
    return null;
  }
  const raw = m[1];
  const char = raw[0] === "~" ? "~" : "`";
  return { char, len: raw.length };
}

export function updateFenceState(state: FenceState, line: string): FenceState {
  const trimmed = line.trimStart();
  if (state.inFence) {
    const open = fenceMatch(trimmed);
    if (open && open.char === state.fenceChar && open.len >= state.fenceLen) {
      return { inFence: false, fenceChar: null, fenceLen: 0 };
    }
    return state;
  }
  const open = fenceMatch(trimmed);
  if (open) {
    return { inFence: true, fenceChar: open.char, fenceLen: open.len };
  }
  return state;
}

export function isEscapedAt(line: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0; i--) {
    if (line[i] === "\\") {
      slashes++;
    } else {
      break;
    }
  }
  return slashes % 2 === 1;
}
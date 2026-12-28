/** Static source-order checks for historical Codex exec scripts. Never run the script. */
const PLAN = 'tools.update_plan';
const HEAD_KEYWORDS = new Set(['if', 'for', 'switch']);
const BLOCK_PREFIXES = new Set(['', ')', ';', '{', '}', 'else', 'try', 'finally', 'do']);
const CONDITIONAL = new Set(['?', '&&', '||', 'else', 'while', 'do']);
const CLOSERS = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

export function isIdentifierPart(char: string | undefined): boolean {
  return /[A-Za-z0-9_$]/.test(char ?? '');
}

export function skipTrivia(source: string, start: number): number {
  let cursor = start;
  while (cursor < source.length) {
    if (/\s/.test(source[cursor])) {
      cursor++;
    } else if (source.startsWith('//', cursor)) {
      cursor += 2;
      while (cursor < source.length && !/[\r\n\u2028\u2029]/.test(source[cursor])) cursor++;
    } else if (source.startsWith('/*', cursor)) {
      const end = source.indexOf('*/', cursor + 2);
      cursor = end < 0 ? source.length : end + 2;
    } else break;
  }
  return cursor;
}

function tokenAt(source: string, start: number) {
  const first = source[start];
  let end = start + 1;
  if (first === '"' || first === "'" || first === '`') {
    while (end < source.length) {
      const char = source[end++];
      if (char === first) return { token: 'literal', end };
      if (char === '\\') end++;
      // Interpolation can itself contain code, including nested templates.
      else if (first === '`' && char === '$' && source[end] === '{') return;
    }
    return;
  }
  // Division and regex literals need a full JS parser to distinguish.
  if (first === '/') return;
  if (isIdentifierPart(first)) {
    if (source.startsWith(PLAN, start) && !isIdentifierPart(source[start + PLAN.length])) {
      return { token: PLAN, end: start + PLAN.length };
    }
    while (isIdentifierPart(source[end])) end++;
  } else if (source.startsWith('=>', start) || source.startsWith('&&', start) || source.startsWith('||', start)) {
    end++;
  }
  return { token: source.slice(start, end), end };
}

interface Frame {
  close: string;
  head: boolean;
  block: boolean;
  deferred: boolean;
  blocked: boolean;
  conditional: boolean;
  arrow: boolean;
  argument: number;
}

function openFrame(parent: Frame, close: string, previous: string, start: number): Frame {
  const blocked = parent.blocked || parent.conditional || parent.arrow;
  const block = close === '}' && BLOCK_PREFIXES.has(previous);
  return {
    close, block,
    head: close === ')' && HEAD_KEYWORDS.has(previous),
    deferred: parent.deferred || parent.arrow || (block && previous === ')' && !parent.conditional),
    blocked: blocked || close === '}',
    conditional: false, arrow: false,
    argument: !blocked && close === ')' && previous === PLAN ? start + 1 : -1,
  };
}

// Parameter defaults and destructuring initializers are not guaranteed to run.
function closesIntoBinding(frame: Frame, source: string, end: number): boolean {
  const next = skipTrivia(source, end);
  if (source.startsWith('=>', next)) return true;
  if (frame.close === ')') return !frame.head && source[next] === '{';
  return source[next] === '=' && source[next + 1] !== '=';
}

// A bare reference, destructuring key or object property is not a call.
// Allow parentheses around the callee and the native optional-call form.
function callsExit(source: string, end: number, frame: Frame, previous: string): boolean {
  if (frame.deferred || frame.arrow || previous === 'function') return false;
  if (frame.close === '}' && !frame.block && ['{', ',', 'get', 'set', 'async', 'static', '*'].includes(previous)) return false;
  let next = skipTrivia(source, end);
  while (source[next] === ')') next = skipTrivia(source, next + 1);
  if (source[next] === '(') return true;
  if (source.startsWith('?.', next)) {
    next = skipTrivia(source, next + 2);
    if (source[next] === '(') return true;
  } else if (source[next] === '.') {
    next = skipTrivia(source, next + 1);
  } else return false;
  for (const method of ['call', 'apply']) {
    if (source.startsWith(method, next) && source[skipTrivia(source, next + method.length)] === '(') return true;
  }
  return false;
}

/**
 * Like JetBrains CodexExecSourceOrder, require positive evidence from lexical
 * ordering. Propagate only the latest candidate when closing each frame, so an
 * arrow parameter can discard its default without rescanning the script.
 */
export function lastReachablePlanArgument(source: string): number {
  if (!source.includes(PLAN)) return -1;
  const root: Frame = {
    close: '', head: false, block: false, deferred: false, blocked: false,
    conditional: false, arrow: false, argument: -1,
  };
  const stack: Frame[] = [];
  let frame = root;
  let previous = '';
  let cursor = 0;
  while (cursor < source.length) {
    const start = skipTrivia(source, cursor);
    if (start === source.length) break;
    const next = tokenAt(source, start);
    // An opaque expression may shadow an earlier snapshot. Do not replay it
    // as the latest one if the rest of the source can contain another call.
    if (!next) return source.includes(PLAN, start) || stack.length ? -1 : root.argument;
    const { token, end } = next;
    const close = CLOSERS.get(token);
    if (close) {
      if (stack.length >= 128) return -1;
      stack.push(frame);
      frame = openFrame(frame, close, previous, start);
    } else if (token === ')' || token === ']' || token === '}') {
      const parent = stack.pop();
      if (!parent || frame.close !== token) return -1;
      if (frame.argument >= 0 && !closesIntoBinding(frame, source, end)) parent.argument = frame.argument;
      if (frame.block) parent.conditional = false;
      if (frame.head) parent.conditional = true;
      frame = parent;
    } else if (token === ';' || token === ',') {
      frame.arrow = false;
      if (token === ';') frame.conditional = frame.head;
    } else if (token === '=>') {
      frame.arrow = true;
    } else if (previous !== '.') {
      if (token === 'exit' && callsExit(source, end, frame, previous)) break;
      if (token === 'throw' && frame === root && !frame.conditional && !frame.arrow) break;
      if (token === 'const' || token === 'let') frame.conditional = false;
      if (CONDITIONAL.has(token)) frame.conditional = true;
    }
    previous = previous === '.' && isIdentifierPart(token[0]) ? 'property' : token;
    cursor = end;
  }
  return root.argument;
}

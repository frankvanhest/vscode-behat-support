/**
 * Minimal PHP scanner that finds Behat 4 step definitions declared with the
 * #[Given], #[When] and #[Then] attributes.
 */

export type StepKeyword = 'Given' | 'When' | 'Then';

export interface Position {
  line: number;
  character: number;
}

export interface StepDefinition {
  keyword: StepKeyword;
  pattern: string;
  /** Fully qualified class, trait or enum name, without leading backslash. */
  className: string | undefined;
  methodName: string;
  /** Position of the method name. */
  methodPosition: Position;
  /** Position of the pattern string literal. */
  patternPosition: Position;
}

type Token =
  | { type: 'ident'; value: string; offset: number }
  | { type: 'string'; value: string; offset: number }
  | { type: 'variable'; value: string; offset: number }
  | { type: 'number'; value: string; offset: number }
  | { type: 'punct'; value: string; offset: number };

const STEP_KEYWORDS = new Set<string>(['Given', 'When', 'Then']);
const CLASS_LIKE = new Set<string>(['class', 'trait', 'enum', 'interface']);

/** Cheap check so files without step attributes are not tokenized. */
export function mayContainStepDefinitions(source: string): boolean {
  return source.includes('#[') && /\b(?:Given|When|Then)\b/.test(source);
}

export interface ClassInfo {
  /** Fully qualified name, without leading backslash. */
  name: string;
  parent: string | undefined;
  traits: string[];
}

export interface PhpFile {
  definitions: StepDefinition[];
  classes: ClassInfo[];
}

export function parseStepDefinitions(source: string): StepDefinition[] {
  return parsePhpFile(source).definitions;
}

/** Cheap check for files that may declare a parent class or use traits (trait `use` is indented, imports are not). */
export function mayDeclareInheritance(source: string): boolean {
  return /\bextends\b/.test(source) || /^[ \t]+use\s+\\?[A-Za-z_][\w\\]*\s*[;,{]/m.test(source);
}

export function parsePhpFile(source: string): PhpFile {
  const tokens = tokenize(source);
  const toPosition = positionResolver(source);
  const definitions: StepDefinition[] = [];
  const classes: ClassInfo[] = [];

  let namespace = '';
  let imports = new Map<string, string>();
  let className: string | undefined;
  let currentClass: ClassInfo | undefined;
  let classBodyDepth: number | undefined;
  let depth = 0;
  let pending: Array<{ keyword: StepKeyword; pattern: string; offset: number }> = [];

  const resolve = (name: string): string => {
    if (name.startsWith('\\')) return name.slice(1);
    const [first, ...rest] = name.split('\\');
    const imported = imports.get(first.toLowerCase());
    if (imported) return [imported, ...rest].join('\\');
    return namespace ? `${namespace}\\${name}` : name;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];

    if (token.type === 'ident') {
      const word = token.value.toLowerCase();
      const next = tokens[i + 1];
      const previous = tokens[i - 1];

      if (word === 'namespace' && next?.type === 'ident') {
        namespace = next.value.replace(/^\\/, '');
        imports = new Map();
        i++;
        continue;
      }

      const isClosureUse = previous?.type === 'punct' && previous.value === ')';
      if (word === 'use' && !isClosureUse && classBodyDepth === undefined && depth <= 1) {
        i = readImports(tokens, i + 1, imports);
        continue;
      }

      if (word === 'use' && classBodyDepth !== undefined && depth === classBodyDepth && currentClass) {
        // trait use inside the class body: `use A, B;` or `use A { ... }`
        for (i++; i < tokens.length; i++) {
          const part = tokens[i];
          if (part.type === 'ident') currentClass.traits.push(resolve(part.value));
          else if (part.type === 'punct' && part.value !== ',') break;
        }
        i--; // let the loop see the terminating ; or {
        continue;
      }

      const isClassConstant = previous?.type === 'punct' && previous.value === '::';
      if (CLASS_LIKE.has(word) && !isClassConstant) {
        if (next?.type === 'ident' && !['extends', 'implements'].includes(next.value.toLowerCase())) {
          className = namespace ? `${namespace}\\${next.value}` : next.value;
          currentClass = { name: className, parent: undefined, traits: [] };
          classes.push(currentClass);
          classBodyDepth = depth + 1;
          if (tokens[i + 2]?.type === 'ident' && tokens[i + 2].value.toLowerCase() === 'extends' && tokens[i + 3]?.type === 'ident') {
            currentClass.parent = resolve(tokens[i + 3].value);
          }
        }
        pending = [];
        continue;
      }

      if (word === 'function') {
        let nameIndex = i + 1;
        if (tokens[nameIndex]?.type === 'punct' && tokens[nameIndex].value === '&') nameIndex++;
        const name = tokens[nameIndex];
        if (name?.type === 'ident' && pending.length > 0) {
          for (const attribute of pending) {
            definitions.push({
              keyword: attribute.keyword,
              pattern: attribute.pattern,
              className,
              methodName: name.value,
              methodPosition: toPosition(name.offset),
              patternPosition: toPosition(attribute.offset),
            });
          }
        }
        pending = [];
        continue;
      }
      continue;
    }

    if (token.type === 'punct' && token.value === '#[') {
      const result = parseAttributeGroup(tokens, i + 1);
      pending.push(...result.steps);
      i = result.end;
      continue;
    }

    if (token.type === 'punct' && token.value === '{') depth++;
    if (token.type === 'punct' && token.value === '}') {
      depth--;
      if (classBodyDepth !== undefined && depth < classBodyDepth) {
        classBodyDepth = undefined;
        currentClass = undefined;
      }
    }

    if (token.type === 'variable' || (token.type === 'punct' && (token.value === ';' || token.value === '{' || token.value === '}'))) {
      pending = [];
    }
  }

  return { definitions, classes };
}

/** Reads `use A\\B;`, `use A\\B as C, D;` and `use A\\{B, C as D};`; returns the index of the closing `;`. */
function readImports(tokens: Token[], start: number, imports: Map<string, string>): number {
  let i = start;
  const kind = tokens[i];
  if (kind?.type === 'ident' && ['function', 'const'].includes(kind.value.toLowerCase())) {
    while (i < tokens.length && !(tokens[i].type === 'punct' && tokens[i].value === ';')) i++;
    return i;
  }

  let prefix = '';
  for (; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'punct' && token.value === ';') return i;
    if (token.type === 'punct' && token.value === '{') {
      continue;
    }
    if (token.type !== 'ident') continue;

    if (tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '{') {
      prefix = token.value.replace(/^\\/, '');
      continue;
    }
    const name = (prefix + token.value).replace(/^\\/, '');
    let alias = name.split('\\').pop() ?? name;
    if (tokens[i + 1]?.type === 'ident' && tokens[i + 1].value.toLowerCase() === 'as' && tokens[i + 2]?.type === 'ident') {
      alias = tokens[i + 2].value;
      i += 2;
    }
    imports.set(alias.toLowerCase(), name);
  }
  return i;
}

function parseAttributeGroup(tokens: Token[], start: number) {
  const steps: Array<{ keyword: StepKeyword; pattern: string; offset: number }> = [];
  let i = start;

  while (i < tokens.length) {
    const token = tokens[i];
    if (token.type === 'punct' && token.value === ']') {
      return { steps, end: i };
    }
    if (token.type === 'punct' && token.value === ',') {
      i++;
      continue;
    }
    if (token.type !== 'ident') {
      i++;
      continue;
    }

    const shortName = token.value.split('\\').pop() ?? '';
    i++;
    if (tokens[i]?.type !== 'punct' || tokens[i].value !== '(') {
      continue;
    }

    // collect the argument tokens up to the matching parenthesis
    let depth = 0;
    const args: Token[] = [];
    for (; i < tokens.length; i++) {
      const argToken = tokens[i];
      if (argToken.type === 'punct' && (argToken.value === '(' || argToken.value === '[')) depth++;
      if (argToken.type === 'punct' && (argToken.value === ')' || argToken.value === ']')) depth--;
      if (depth === 0) {
        i++;
        break;
      }
      if (!(depth === 1 && argToken.type === 'punct' && argToken.value === '(' && args.length === 0)) {
        args.push(argToken);
      }
    }

    if (!STEP_KEYWORDS.has(shortName)) {
      continue;
    }
    const pattern = readPatternArgument(args);
    if (pattern) {
      steps.push({ keyword: shortName as StepKeyword, ...pattern });
    }
  }
  return { steps, end: i };
}

/** Reads `'pattern'`, `pattern: 'pattern'` or `'pat' . 'tern'` from the attribute arguments. */
function readPatternArgument(args: Token[]): { pattern: string; offset: number } | undefined {
  let i = 0;
  if (args[0]?.type === 'ident' && args[1]?.type === 'punct' && args[1].value === ':') {
    if (args[0].value !== 'pattern') return undefined;
    i = 2;
  }
  const first = args[i];
  if (first?.type !== 'string') return undefined;

  let pattern = first.value;
  i++;
  while (args[i]?.type === 'punct' && args[i].value === '.' && args[i + 1]?.type === 'string') {
    pattern += args[i + 1].value;
    i += 2;
  }
  const next = args[i];
  if (next && !(next.type === 'punct' && next.value === ',')) {
    return undefined; // pattern built from constants or other expressions
  }
  return { pattern, offset: first.offset };
}

function positionResolver(source: string): (offset: number) => Position {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') lineStarts.push(i + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return { line: low, character: offset - lineStarts[low] };
  };
}

const IDENT_START = /[A-Za-z_\\\x80-￿]/;
const IDENT_PART = /[\w\\\x80-￿]/;

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const length = source.length;

  while (i < length) {
    const char = source[i];

    if (/\s/.test(char)) {
      i++;
      continue;
    }

    if (source.startsWith('<?php', i)) {
      i += 5;
      continue;
    }
    if (source.startsWith('<?=', i)) {
      i += 3;
      continue;
    }

    if (char === '#' && source[i + 1] === '[') {
      tokens.push({ type: 'punct', value: '#[', offset: i });
      i += 2;
      continue;
    }

    if (char === '#' || (char === '/' && source[i + 1] === '/')) {
      while (i < length && source[i] !== '\n' && !source.startsWith('?>', i)) i++;
      continue;
    }

    if (char === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? length : end + 2;
      continue;
    }

    if (char === "'") {
      const { value, end } = readSingleQuoted(source, i);
      tokens.push({ type: 'string', value, offset: i });
      i = end;
      continue;
    }

    if (char === '"') {
      const { value, end } = readDoubleQuoted(source, i);
      tokens.push({ type: 'string', value, offset: i });
      i = end;
      continue;
    }

    if (char === '`') {
      const end = source.indexOf('`', i + 1);
      i = end === -1 ? length : end + 1;
      continue;
    }

    if (source.startsWith('<<<', i)) {
      const heredoc = readHeredoc(source, i);
      if (heredoc) {
        tokens.push({ type: 'string', value: heredoc.value, offset: i });
        i = heredoc.end;
        continue;
      }
    }

    if (char === '$' && IDENT_START.test(source[i + 1] ?? '')) {
      let end = i + 1;
      while (end < length && /[\w\x80-￿]/.test(source[end])) end++;
      tokens.push({ type: 'variable', value: source.slice(i, end), offset: i });
      i = end;
      continue;
    }

    if (IDENT_START.test(char)) {
      let end = i + 1;
      while (end < length && IDENT_PART.test(source[end])) end++;
      tokens.push({ type: 'ident', value: source.slice(i, end), offset: i });
      i = end;
      continue;
    }

    if (/\d/.test(char)) {
      let end = i + 1;
      while (end < length && /[\w.]/.test(source[end])) end++;
      tokens.push({ type: 'number', value: source.slice(i, end), offset: i });
      i = end;
      continue;
    }

    if (char === ':' && source[i + 1] === ':') {
      tokens.push({ type: 'punct', value: '::', offset: i });
      i += 2;
      continue;
    }

    tokens.push({ type: 'punct', value: char, offset: i });
    i++;
  }

  return tokens;
}

function readSingleQuoted(source: string, start: number): { value: string; end: number } {
  let value = '';
  let i = start + 1;
  while (i < source.length) {
    const char = source[i];
    if (char === '\\' && (source[i + 1] === "'" || source[i + 1] === '\\')) {
      value += source[i + 1];
      i += 2;
      continue;
    }
    if (char === "'") {
      return { value, end: i + 1 };
    }
    value += char;
    i++;
  }
  return { value, end: i };
}

function readDoubleQuoted(source: string, start: number): { value: string; end: number } {
  let i = start + 1;
  while (i < source.length && source[i] !== '"') {
    i += source[i] === '\\' ? 2 : 1;
  }
  return { value: unescapeDoubleQuoted(source.slice(start + 1, i)), end: i + 1 };
}

const SIMPLE_ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  v: '\v',
  e: '\x1b',
  f: '\f',
  '\\': '\\',
  $: '$',
  '"': '"',
};

/** Applies PHP double-quoted string escapes; unknown escapes keep their backslash like PHP does. */
export function unescapeDoubleQuoted(raw: string, quote: '"' | null = '"'): string {
  return raw.replace(/\\(u\{[0-9A-Fa-f]+\}|x[0-9A-Fa-f]{1,2}|[0-7]{1,3}|.)/gs, (match, escape: string) => {
    if (escape === '"' && quote === null) return match;
    if (escape in SIMPLE_ESCAPES) return SIMPLE_ESCAPES[escape];
    if (escape.startsWith('u{')) return String.fromCodePoint(parseInt(escape.slice(2, -1), 16));
    if (escape[0] === 'x' && escape.length > 1) return String.fromCharCode(parseInt(escape.slice(1), 16));
    if (/^[0-7]+$/.test(escape)) return String.fromCharCode(parseInt(escape, 8) & 0xff);
    return match;
  });
}

function readHeredoc(source: string, start: number): { value: string; end: number } | undefined {
  const header = /^<<<[ \t]*(["']?)([A-Za-z_]\w*)\1\r?\n/.exec(source.slice(start, start + 200));
  if (!header) return undefined;
  const nowdoc = header[1] === "'";
  const label = header[2];
  const bodyStart = start + header[0].length;
  const closing = new RegExp(`^([ \\t]*)${label}\\b`, 'm');
  const rest = source.slice(bodyStart);
  const match = closing.exec(rest);
  if (!match) return undefined;

  const indent = match[1];
  let body = rest.slice(0, Math.max(0, match.index - 1)).replace(/\r$/, '');
  if (indent) {
    body = body
      .split('\n')
      .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
      .join('\n');
  }
  return {
    value: nowdoc ? body : unescapeDoubleQuoted(body, null),
    end: bodyStart + match.index + match[0].length,
  };
}

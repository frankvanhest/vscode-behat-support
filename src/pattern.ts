/**
 * Converts Behat step patterns (turnip syntax or PCRE regex) into JavaScript regular expressions.
 *
 * The conversion mirrors Behat's own RegexPatternPolicy and TurnipPatternPolicy so a step that
 * matches here also matches when Behat runs.
 */

export type PatternKind = 'regex' | 'turnip';

export interface CompiledPattern {
  kind: PatternKind;
  regex: RegExp;
}

export class PatternError extends Error {}

// Same check as Behat's RegexPatternPolicy::supportsPattern().
const REGEX_PATTERN = /^(?:\{.*\}|([~/#`]).*\1)[imsxADSUXJu]*$/s;

// Behat's TurnipPatternPolicy::TOKEN_REGEX, with an unnamed group (JavaScript rejects duplicate group names).
const TURNIP_TOKEN = `["']?((?<=")[^"]*(?=")|(?<=')[^']*(?=')|\\-?[\\w\\.\\,]+)['"]?`;

export function isRegexPattern(pattern: string): boolean {
  return REGEX_PATTERN.test(pattern);
}

export function compilePattern(pattern: string): CompiledPattern {
  if (isRegexPattern(pattern)) {
    return { kind: 'regex', regex: compilePcre(pattern) };
  }
  return { kind: 'turnip', regex: compileTurnip(pattern) };
}

/** Escapes the same characters as PHP's preg_quote($str, '/'). */
function pregQuote(value: string): string {
  return value.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/\0]/g, (char) => (char === '\0' ? '\\000' : '\\' + char));
}

export function turnipToRegexSource(pattern: string): string {
  let regex = pregQuote(pattern);
  // :placeholder -> token capture group
  regex = regex.replace(/\\:(\w+)/g, () => TURNIP_TOKEN);
  // word(s) and (optional words) -> optional groups
  regex = regex.replace(/(\s)?\\\(([^\\]+)\\\)(\s)?/g, (_m, before?: string, word?: string, after?: string) =>
    `(?:${before ?? ''})?(?:${word ?? ''})?(?:${after ?? ''})?`,
  );
  // word/alternative -> alternation; like Behat only pairs are replaced, so a/b/c becomes (?:a|b)/c
  regex = regex.replace(/(\w+)\\\/(\w+)/g, '(?:$1|$2)');
  return regex.replace(/\\\//g, '/');
}

function compileTurnip(pattern: string): RegExp {
  // Behat compiles turnip patterns with /iu; PHP's u modifier makes \w match any unicode letter.
  const source = '^' + pcreBodyToJs(turnipToRegexSource(pattern), true) + '$';
  try {
    return new RegExp(source, 'iud');
  } catch (error) {
    throw new PatternError(`Cannot convert turnip pattern: ${(error as Error).message}`);
  }
}

const PAIRED_DELIMITERS: Record<string, string> = { '{': '}', '(': ')', '[': ']', '<': '>' };

function compilePcre(pattern: string): RegExp {
  const open = pattern[0];
  const close = PAIRED_DELIMITERS[open] ?? open;
  const end = pattern.lastIndexOf(close);
  if (end <= 0) {
    throw new PatternError('Missing closing regex delimiter');
  }
  let body = pattern.slice(1, end);
  const modifiers = pattern.slice(end + 1);

  const flags = new Set<string>(['d']);
  for (const modifier of modifiers) {
    if (modifier === 'i' || modifier === 'm' || modifier === 's' || modifier === 'u') {
      flags.add(modifier);
    }
  }
  if (modifiers.includes('x')) {
    body = stripExtendedSyntax(body);
  }

  const inlineFlags = /^\(\?([imsx]+)\)/.exec(body);
  if (inlineFlags) {
    body = body.slice(inlineFlags[0].length);
    for (const flag of inlineFlags[1]) {
      if (flag === 'x') {
        body = stripExtendedSyntax(body);
      } else {
        flags.add(flag);
      }
    }
  }

  let source = pcreBodyToJs(body, flags.has('u'));
  if (/\\[pPX]/.test(source)) {
    flags.add('u');
  }
  if (flags.has('u')) {
    source = source.replace(/\\X/g, '(?:\\P{M}\\p{M}*)');
  }

  try {
    return new RegExp(source, [...flags].join(''));
  } catch (error) {
    throw new PatternError(`Cannot convert regex pattern: ${(error as Error).message}`);
  }
}

// JavaScript (in unicode mode) only allows escaping these characters; PCRE allows escaping any punctuation.
const ESCAPABLE = new Set('^$\\.*+?()[]{}|/'.split(''));

const UNICODE_CLASSES: Record<string, [string, string]> = {
  w: ['[\\p{L}\\p{N}_]', '\\p{L}\\p{N}_'],
  W: ['[^\\p{L}\\p{N}_]', '\\P{L}'],
  d: ['\\p{Nd}', '\\p{Nd}'],
  D: ['\\P{Nd}', '\\P{Nd}'],
};

/**
 * Rewrites PCRE-only syntax into its JavaScript equivalent. With `unicode` the result is meant for a
 * RegExp with the u flag and \w and \d follow PHP's /u behaviour (they match unicode letters and digits).
 */
export function pcreBodyToJs(body: string, unicode = false): string {
  let out = '';
  let inClass = false;
  for (let i = 0; i < body.length; i++) {
    const char = body[i];

    if (char === '\\') {
      const next = body[i + 1];
      if (next === undefined) {
        out += '\\\\';
        continue;
      }
      i++;
      if (!inClass && next === 'A') {
        out += '^';
      } else if (!inClass && (next === 'z' || next === 'Z')) {
        out += '$';
      } else if (unicode && next in UNICODE_CLASSES) {
        out += UNICODE_CLASSES[next][inClass ? 1 : 0];
      } else if (next === 'h') {
        out += inClass ? ' \\t' : '[ \\t]';
      } else if (/[A-Za-z0-9]/.test(next) || ESCAPABLE.has(next) || (inClass && next === '-')) {
        out += '\\' + next;
      } else {
        out += next; // PCRE identity escape such as \# \: \' \"
      }
      continue;
    }

    if (inClass) {
      if (char === ']') {
        inClass = false;
      }
      out += char;
      continue;
    }

    if (char === '[') {
      inClass = true;
      out += char;
      // a ] directly after [ or [^ is a literal in PCRE
      if (body[i + 1] === '^') {
        out += '^';
        i++;
      }
      if (body[i + 1] === ']') {
        out += '\\]';
        i++;
      }
      continue;
    }

    if (char === '(' && body[i + 1] === '?') {
      const rest = body.slice(i);
      const named = /^\(\?P?<([A-Za-z_]\w*)>/.exec(rest) ?? /^\(\?'([A-Za-z_]\w*)'/.exec(rest);
      if (named) {
        out += `(?<${named[1]}>`;
        i += named[0].length - 1;
        continue;
      }
      const backReference = /^\(\?P=([A-Za-z_]\w*)\)/.exec(rest);
      if (backReference) {
        out += `\\k<${backReference[1]}>`;
        i += backReference[0].length - 1;
        continue;
      }
      if (rest.startsWith('(?>')) {
        out += '(?:'; // atomic group
        i += 2;
        continue;
      }
    }

    // possessive quantifiers (a++, a*+, a?+, a{2}+) become greedy ones
    if (char === '+' && i > 0 && /[+*?}]/.test(body[i - 1]) && body[i - 2] !== '\\' && out.length > 0) {
      const previous = out[out.length - 1];
      if (previous === '+' || previous === '*' || previous === '?' || previous === '}') {
        continue;
      }
    }

    out += char;
  }
  return out;
}

function stripExtendedSyntax(body: string): string {
  let out = '';
  let inClass = false;
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (char === '\\') {
      out += char + (body[i + 1] ?? '');
      i++;
      continue;
    }
    if (inClass) {
      if (char === ']') inClass = false;
      out += char;
      continue;
    }
    if (char === '[') {
      inClass = true;
      out += char;
      continue;
    }
    if (/\s/.test(char)) continue;
    if (char === '#') {
      while (i < body.length && body[i] !== '\n') i++;
      continue;
    }
    out += char;
  }
  return out;
}

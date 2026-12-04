#!/usr/bin/env node
//
// Compare api-extractor reports and report breaking changes.
//
// Usage: node scripts/api-compat.mjs <release.api.md> <head.api.md> [<base.api.md>]
//
// A declaration line (keyed by the declarations that enclose it) that is in
// the release report but not in the head report has been removed or changed:
// that is a break. Lines only in the head report are additions, which are
// fine. The check is deliberately conservative: a change that is compatible in
// practice usually still counts. The one exception is making a required
// property optional on an interface the API only takes as input (see
// inputOnlyInterfaces): callers that set the property still compile, and the
// SDK never hands such an object back for callers to read.
//
// With a base report, breaks that the base branch already has are reported
// as inherited and do not fail the check, so a PR is only blamed for the
// breaks it introduces.
//
// Exits 1 if the head has breaks the base does not, 0 otherwise.

import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The lines of the code block in an api-extractor report. */
function reportLines(report) {
  const start = report.indexOf('```ts');
  const end = report.lastIndexOf('```');
  if (start === -1 || end <= start) throw new Error('not an api-extractor report');
  return report.slice(start + '```ts'.length, end).split('\n');
}

/** The set of declaration keys in an api-extractor report. */
export function apiEntries(report) {
  const entries = new Set();
  const scope = [];
  for (const raw of reportLines(report)) {
    let line = raw.trim();
    if (line === '' || line.startsWith('//')) continue;
    // A string constant's value (such as VERSION) is not part of its contract.
    line = line.replace(/^(export )?(declare )?const (\w+) = "[^"]*";$/, '$1const $3: string;');
    entries.add(`${scope.join(' > ')} :: ${line}`);
    const closed = line.startsWith('}') ? scope.pop() : undefined;
    if (line.endsWith('{')) {
      const opened = line.slice(0, -1).trim();
      // A line such as "} | {" closes one branch of a declaration and opens
      // the next; key the new branch under the same declaration.
      scope.push(closed === undefined ? opened : `${closed} ${opened}`);
    }
  }
  return entries;
}

const INTERFACE_DECL = /^(?:export )?(?:declare )?interface (\w+)\b/;

const CALLABLE_DECL = /^(?:export )?(?:declare )?(?:abstract )?(?:class|function) /;

/**
 * Whether every occurrence of `name` in `line` is a parameter type of the method or function
 * the line declares, as in `f(p: Name)`.
 */
function onlyAsParameter(line, name) {
  const word = new RegExp(`\\b${name}\\b`, 'g');
  for (const m of line.matchAll(word)) {
    const open = [];
    for (let i = 0; i < m.index; i += 1) {
      if (line[i] === '(') open.push(i);
      else if (line[i] === ')') open.pop();
    }
    // Outside parentheses is a field, return or alias type; nested deeper is a callback's
    // parameter, which the SDK passes to the caller.
    if (open.length !== 1) return false;
    // The parentheses must follow a method or function name, not `=` or `:` as in a
    // function type (`type F = (p: Name) => void`, `onDone: (p: Name) => void`).
    if (!/[\w$]\??(<[^()]*>)?$/.test(line.slice(0, open[0]))) return false;
  }
  return true;
}

/**
 * Names of the interfaces in a report that the API only takes as input: outside its own
 * declaration, every mention is a parameter type of a method or function of an exported class
 * or function (which the caller calls), or the `extends` of another input-only interface.
 * Anything else (a field, a return type, a type alias, a function type, a callback's parameter,
 * a method of an interface the caller may implement) makes the interface an output too.
 */
export function inputOnlyInterfaces(report) {
  const lines = [];
  const declared = new Set();
  let owner = null;
  let callable = false;
  let depth = 0;
  for (const raw of reportLines(report)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('//')) continue;
    const decl = depth === 0 ? INTERFACE_DECL.exec(line) : null;
    if (depth === 0) {
      owner = decl ? decl[1] : null;
      callable = CALLABLE_DECL.test(line);
    }
    if (decl) declared.add(decl[1]);
    lines.push({ line, owner, callable, decl: decl ? decl[1] : null });
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
  }

  const inputOnly = new Set(declared);
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of inputOnly) {
      const word = new RegExp(`\\b${name}\\b`);
      const ok = lines.every(({ line, owner: o, callable, decl }) => {
        if (!word.test(line)) return true;
        if (decl === name || (o === name && decl === null)) return true;
        if (decl !== null && /\bextends\b/.test(line)) return inputOnly.has(decl);
        return callable && onlyAsParameter(line, name);
      });
      if (!ok) {
        inputOnly.delete(name);
        changed = true;
      }
    }
  }
  return inputOnly;
}

/**
 * Breaks of `release` in `other`, leaving out required properties of input-only
 * interfaces that `other` keeps as optional with the same type.
 */
function breaks(releaseReport, otherReport) {
  const other = apiEntries(otherReport);
  const inputOnly = inputOnlyInterfaces(releaseReport);
  const otherInputOnly = inputOnlyInterfaces(otherReport);
  return removed(apiEntries(releaseReport), other).filter((entry) => {
    const [scope, member] = entry.split(' :: ');
    const name = INTERFACE_DECL.exec(scope)?.[1];
    if (scope.includes(' > ') || !name || !inputOnly.has(name) || !otherInputOnly.has(name)) {
      return true;
    }
    const prop = /^(\w+): (.+)$/.exec(member);
    return !(prop && other.has(`${scope} :: ${prop[1]}?: ${prop[2]}`));
  });
}

/** Entries of `before` missing from `after`. */
export function removed(before, after) {
  return [...before].filter((e) => !after.has(e)).sort();
}

/**
 * Compare report texts. `introduced` are breaks the head has and the base
 * does not; `inherited` are breaks the base branch already has.
 */
export function compareReports(releaseReport, headReport, baseReport) {
  const headBreaks = breaks(releaseReport, headReport);
  const onBase = new Set(baseReport === undefined ? [] : breaks(releaseReport, baseReport));
  return {
    introduced: headBreaks.filter((b) => !onBase.has(b)),
    inherited: headBreaks.filter((b) => onBase.has(b)),
  };
}

function main(argv) {
  const [releasePath, headPath, basePath] = argv;
  if (!releasePath || !headPath) {
    console.error('usage: node scripts/api-compat.mjs <release.api.md> <head.api.md> [<base.api.md>]');
    process.exit(2);
  }
  const read = (p) => readFileSync(p, 'utf8');
  const { introduced, inherited: stillInherited } = compareReports(
    read(releasePath),
    read(headPath),
    basePath ? read(basePath) : undefined,
  );

  if (stillInherited.length > 0) {
    console.log(
      `::warning title=Unreleased breaking changes::The base branch already removes or changes ${stillInherited.length} public API declaration(s) since the last release. They need a major version bump when released.`,
    );
    console.log('Already on the base branch (not caused by this PR):');
    for (const b of stillInherited) console.log(`  - ${b}`);
  }
  if (introduced.length > 0) {
    console.log('This PR removes or changes these public API declarations since the last release:');
    for (const b of introduced) console.log(`  - ${b}`);
    process.exit(1);
  }
  console.log('No new breaking changes to the public API since the last release.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2));
}

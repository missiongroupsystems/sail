import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Reads the server's source and works out, for every `appendEvent` call, which event types it can write. A type is
 * followed through literals, conditionals, template strings, local constants, the parameters of a wrapper function
 * (`emit(c, p, order, "order.fired", ...)`) and properties set to literals (`aggregateKind: "table"`). A call whose type
 * cannot be followed is reported, so a new call site written another way fails the test instead of being skipped.
 */
export type EventSite = { file: string; line: number; types: string[] };
export type EventScan = { sites: EventSite[]; unresolved: string[] };

class Unresolved extends Error {}

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

export function scanEventTypes(srcDir: string, tsconfig: string): EventScan {
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfig, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)); } });
  if (!parsed) throw new Error(`cannot read ${tsconfig}`);
  const program = ts.createProgram(tsFiles(srcDir), parsed.options);
  const checker = program.getTypeChecker();
  const files = tsFiles(srcDir).map((path) => program.getSourceFile(path)!);
  /** The checker's answer when it already knows the value is one of some string literals (narrowed unions included). */
  const literalTypes = (e: ts.Expression): Set<string> | null => {
    const t = checker.getTypeAtLocation(e);
    const parts = t.isUnion() ? t.types : [t];
    return parts.every((p) => p.isStringLiteral()) ? new Set(parts.map((p) => (p as ts.StringLiteralType).value)) : null;
  };
  const all = <T extends ts.Node>(sf: ts.SourceFile, test: (n: ts.Node) => n is T): T[] => {
    const out: T[] = [];
    const visit = (n: ts.Node) => {
      if (test(n)) out.push(n);
      n.forEachChild(visit);
    };
    visit(sf);
    return out;
  };
  const where = (n: ts.Node) => {
    const sf = n.getSourceFile();
    return `${relative(srcDir, sf.fileName)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  };
  const callsNamed = (sf: ts.SourceFile, name: string) => all(sf, ts.isCallExpression).filter((c) => ts.isIdentifier(c.expression) && c.expression.text === name);

  /** Properties anywhere in the source set to a string literal, by name: `aggregateKind: "table"`. */
  const literalProperties = (name: string): string[] =>
    files.flatMap((sf) => all(sf, ts.isPropertyAssignment).filter((p) => p.name.getText() === name && ts.isStringLiteral(p.initializer)).map((p) => (p.initializer as ts.StringLiteral).text));

  const resolve = (e: ts.Expression, depth = 0): Set<string> => {
    if (depth > 8) throw new Unresolved(`too deep at ${where(e)}`);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return new Set([e.text]);
    if (ts.isParenthesizedExpression(e)) return resolve(e.expression, depth + 1);
    if (ts.isConditionalExpression(e)) return new Set([...resolve(e.whenTrue, depth + 1), ...resolve(e.whenFalse, depth + 1)]);
    if (ts.isTemplateExpression(e)) {
      let out = [e.head.text];
      for (const span of e.templateSpans) {
        const parts = [...resolve(span.expression, depth + 1)];
        out = out.flatMap((pre) => parts.map((p) => pre + p + span.literal.text));
      }
      return new Set(out);
    }
    const known = literalTypes(e);
    if (known) return known;
    if (ts.isPropertyAccessExpression(e)) {
      const found = literalProperties(e.name.text);
      if (!found.length) throw new Unresolved(`no literal property ${e.name.text} for ${where(e)}`);
      return new Set(found);
    }
    if (ts.isIdentifier(e)) return resolveName(e, depth);
    throw new Unresolved(`cannot follow ${ts.SyntaxKind[e.kind]} at ${where(e)}`);
  };

  const resolveName = (id: ts.Identifier, depth: number): Set<string> => {
    const name = id.text;
    for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
      // A parameter of an enclosing function: follow every call of that function in the same file.
      if (ts.isFunctionLike(n)) {
        const i = n.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === name);
        if (i >= 0) {
          const fnName = ts.isFunctionDeclaration(n) && n.name ? n.name.text : ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name) ? n.parent.name.text : null;
          if (!fnName) throw new Unresolved(`parameter ${name} of an unnamed function at ${where(id)}`);
          const calls = callsNamed(id.getSourceFile(), fnName);
          if (!calls.length) throw new Unresolved(`no calls of ${fnName} for ${where(id)}`);
          const out = new Set<string>();
          for (const c of calls) {
            const arg = c.arguments[i];
            if (!arg) throw new Unresolved(`call of ${fnName} without argument ${i} at ${where(c)}`);
            for (const t of resolve(arg, depth + 1)) out.add(t);
          }
          return out;
        }
      }
      // A constant declared in an enclosing block or the file.
      if (ts.isBlock(n) || ts.isSourceFile(n)) {
        for (const st of n.statements) {
          if (!ts.isVariableStatement(st)) continue;
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.name.text === name) {
              if (!d.initializer) throw new Unresolved(`${name} has no initializer at ${where(d)}`);
              return resolve(d.initializer, depth + 1);
            }
          }
        }
      }
    }
    throw new Unresolved(`cannot find ${name} at ${where(id)}`);
  };

  const sites: EventSite[] = [];
  const unresolved: string[] = [];
  for (const sf of files) {
    for (const call of callsNamed(sf, "appendEvent")) {
      try {
        const arg = call.arguments[0];
        if (!arg || !ts.isObjectLiteralExpression(arg)) throw new Unresolved(`appendEvent without an object literal at ${where(call)}`);
        const prop = arg.properties.find((p) => p.name?.getText() === "type");
        if (!prop) throw new Unresolved(`appendEvent without a type at ${where(call)}`);
        const types = ts.isPropertyAssignment(prop) ? resolve(prop.initializer) : ts.isShorthandPropertyAssignment(prop) ? resolveName(prop.name, 0) : null;
        if (!types) throw new Unresolved(`cannot read the type at ${where(call)}`);
        sites.push({ file: relative(srcDir, sf.fileName), line: sf.getLineAndCharacterOfPosition(call.getStart()).line + 1, types: [...types].sort() });
      } catch (e) {
        if (e instanceof Unresolved) unresolved.push(e.message);
        else throw e;
      }
    }
  }
  return { sites, unresolved };
}

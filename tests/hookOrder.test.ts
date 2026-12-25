import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

// React keeps the state of a component by the order of its hook calls, so every render must make the same
// calls. A hook after `if (!open) return null`, or inside a condition or a loop, passes the type check and
// every test that renders the window once. The window then fails with "Rendered fewer hooks than expected"
// when it closes, as the Pack Builder did.

const CLIENT = path.join(import.meta.dirname, '..', 'src', 'client');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

const isFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);

/** The name a function is known by: its own, or the variable or property it is assigned to (through memo and the like) */
function nameOf(node: ts.FunctionLikeDeclaration): string {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  let parent: ts.Node = node.parent;
  while (ts.isCallExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) parent = parent.parent;
  if ((ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && ts.isIdentifier(parent.name)) return parent.name.text;
  return '';
}

function hookName(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
  return /^use[A-Z0-9]/.test(name) ? name : undefined;
}

/** Everything in `node` that runs as part of the same function: callbacks and nested components are left out */
function own(node: ts.Node, visit: (node: ts.Node, conditional: boolean) => void, conditional = false): void {
  visit(node, conditional);
  node.forEachChild((child) => {
    if (isFunction(child) || ts.isClassLike(child)) return;
    const branch = (ts.isIfStatement(node) && child !== node.expression)
      || (ts.isConditionalExpression(node) && child !== node.condition)
      || (ts.isBinaryExpression(node) && child === node.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))
      || ((ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node)
        || ts.isDoStatement(node)) && child === node.statement)
      || ts.isCaseClause(node) || ts.isDefaultClause(node) || ts.isCatchClause(node);
    own(child, visit, conditional || branch);
  });
}

export function hookOrderProblems(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const problems: string[] = [];
  const at = (node: ts.Node) => path.basename(file) + ':' + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
  const check = (fn: ts.FunctionLikeDeclaration) => {
    if (!fn.body || !ts.isBlock(fn.body) || !/^(?:[A-Z]|use[A-Z0-9])/.test(nameOf(fn))) return;
    let returned: ts.Node | undefined;
    for (const statement of fn.body.statements) {
      // A helper declared inside the component returns from itself, not from the component
      if (isFunction(statement) || ts.isClassLike(statement)) continue;
      let leaves: ts.Node | undefined;
      own(statement, (node, conditional) => {
        const hook = hookName(node);
        if (hook && returned) problems.push(`${at(node)} ${hook} in ${nameOf(fn)} comes after the return on line ${at(returned).split(':')[1]}`);
        else if (hook && conditional) problems.push(`${at(node)} ${hook} in ${nameOf(fn)} is called conditionally`);
        if (ts.isReturnStatement(node)) leaves ??= node;
      });
      returned ??= leaves;
    }
  };
  const walk = (node: ts.Node) => {
    if (isFunction(node)) check(node);
    node.forEachChild(walk);
  };
  walk(source);
  return problems;
}

test('the check sees a hook after an early return, in a condition and in a loop, and nothing in sound code', () => {
  const problems = (body: string) => hookOrderProblems('Sample.tsx', body);
  assert.deepEqual(problems(`export function Panel({open}:{open:boolean}) {
    const [a,setA]=useState(0);
    if(!open)return null;
    const later=useRef(0);
    return <div>{a}{later.current}</div>;
  }`), ['Sample.tsx:4 useRef in Panel comes after the return on line 3']);
  assert.deepEqual(problems(`const useThing=(on:boolean)=>{ if(on){ useEffect(()=>{},[]); } return on&&useMemo(()=>1,[]); };`),
    ['Sample.tsx:1 useEffect in useThing is called conditionally', 'Sample.tsx:1 useMemo in useThing is called conditionally']);
  assert.deepEqual(problems(`export const List=memo(function List({rows}:{rows:number[]}) { for(const r of rows){ React.useState(r); } return null; });`),
    ['Sample.tsx:1 useState in List is called conditionally']);
  assert.deepEqual(problems(`export function Panel({open,items}:{open:boolean;items:number[]}) {
    const [a,setA]=useState(open?1:0);
    const total=useMemo(()=>items.reduce((n,i)=>n+i,0),[items]);
    useEffect(()=>{ if(open)setA(total); return ()=>setA(0); },[open,total]);
    const click=useCallback(()=>{ if(open)return; setA(n=>n+1); },[open]);
    if(!open)return null;
    return <button onClick={click}>{items.map(i=><Row key={i} value={i}/>)}{a}</button>;
  }
  function helper(on:boolean){ if(on)return 1; return useless(2); }`), []);
});

test('no component or hook of the interface calls a hook after an early return or conditionally', () => {
  const files = sources(CLIENT);
  assert.ok(files.length > 100, 'the interface sources were found');
  const problems = files.flatMap((file) => hookOrderProblems(file, fs.readFileSync(file, 'utf8')));
  assert.deepEqual(problems, []);
});

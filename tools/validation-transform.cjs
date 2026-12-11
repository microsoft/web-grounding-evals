// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

const { parse } = require('acorn');
const { simple } = require('acorn-walk');
const methods = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync']);

// Only known schema receivers may change; a new parse call requires explicit review.
function guardSchemaCalls(source, namespace, {
  schemaNames = [], nonSchemaReceivers = [], sourceType = 'module', outputNamespace = namespace,
} = {}) {
  const timestampEdits = [];
  simple(parse(source, { ecmaVersion: 'latest', sourceType }), { CallExpression(node) {
    const member = node.callee;
    if (member.type !== 'MemberExpression' || member.computed || member.property.name !== 'datetime') return;
    const constructor = member.object;
    if (constructor.type !== 'CallExpression' || constructor.callee.type !== 'MemberExpression' ||
      constructor.callee.object.name !== namespace || constructor.callee.property.name !== 'string') return;
    const [options] = node.arguments;
    if (constructor.arguments.length || node.arguments.length > 1 || options &&
      (options.type !== 'ObjectExpression' || options.properties.length !== 1 ||
        options.properties[0].key.name !== 'offset' || options.properties[0].value.value !== true)) {
      throw new Error('Unreviewed v1 timestamp schema options');
    }
    timestampEdits.push({ start: node.start, end: node.end,
      text: `${outputNamespace}.v1Timestamp(${options ? source.slice(options.start, options.end) : ''})` });
  } });
  for (const edit of timestampEdits.sort((left, right) => right.start - left.start)) {
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  }
  const tree = parse(source, { ecmaVersion: 'latest', sourceType });
  const names = new Set(schemaNames);
  for (const statement of tree.body) {
    if (statement.type !== 'ImportDeclaration') continue;
    for (const specifier of statement.specifiers) {
      if (/Schema$/u.test(specifier.local.name)) names.add(specifier.local.name);
    }
  }
  const edits = [];
  const untouched = [];
  const schemaExpression = expression => {
    if (expression.type === 'Identifier') return names.has(expression.name);
    if (expression.type !== 'CallExpression' || expression.callee.type !== 'MemberExpression') return false;
    const receiver = expression.callee.object;
    return receiver.type === 'Identifier' && [namespace, outputNamespace].includes(receiver.name) ||
      schemaExpression(receiver);
  };
  let changed;
  do {
    changed = false;
    simple(tree, { VariableDeclarator(node) {
      if (node.id.type === 'Identifier' && node.init && schemaExpression(node.init) && !names.has(node.id.name)) {
        names.add(node.id.name);
        changed = true;
      }
    } });
  } while (changed);
  simple(tree, { CallExpression(node) {
    const member = node.callee;
    if (member.type !== 'MemberExpression' || member.computed || !methods.has(member.property.name)) return;
    const receiver = member.object;
    if (receiver.type === 'Identifier' && ['Date', 'JSON', namespace].includes(receiver.name)) return;
    if (nonSchemaReceivers.includes(source.slice(receiver.start, receiver.end))) return;
    if (!schemaExpression(receiver)) {
      untouched.push(source.slice(node.start, node.end));
      return;
    }
    if (node.arguments.length !== 1 || node.arguments[0].type === 'SpreadElement') {
      throw new Error('Schema parse options require explicit migration review');
    }
    const opening = source.indexOf('(', member.end);
    if (opening < 0 || source.slice(member.end, opening).trim()) throw new Error('Unreviewed parse call syntax');
    const separator = /[\r\n]/u.test(source.slice(opening + 1, node.arguments[0].start)) ? ',' : ', ';
    edits.push({ start: node.start, end: opening + 1,
      text: `${outputNamespace}.${member.property.name}(${source.slice(receiver.start, receiver.end)}${separator}` });
  } });
  if (untouched.length) throw new Error(`Unreviewed parse receivers:\n${untouched.join('\n')}`);
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  }
  return { source, count: edits.length, timestampCount: timestampEdits.length };
}

module.exports = { guardSchemaCalls };

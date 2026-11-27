// Lint rule: a file under src/policy may import only from inside src/policy.
// No other module, no npm package, no Node built-in. This keeps the policy
// engine pure, so it can be tested, fuzzed and reasoned about on its own.

import path from 'node:path';

const POLICY_DIR = path.resolve(import.meta.dirname, '..', 'src', 'policy');

function isRelative(specifier) {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

function isInsidePolicy(absolutePath) {
  const relative = path.relative(POLICY_DIR, absolutePath);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'src/policy may import only from inside src/policy',
    },
    schema: [],
    messages: {
      external:
        "src/policy must stay pure: '{{specifier}}' is a package or built-in. Import only from inside src/policy.",
      outside:
        "src/policy must stay pure: '{{specifier}}' is outside src/policy. Import only from inside src/policy.",
      dynamic:
        'src/policy must stay pure: imports here must use a plain string path inside src/policy.',
    },
  },
  create(context) {
    const fileDir = path.dirname(context.filename);

    function check(sourceNode) {
      if (!sourceNode) return;
      // TSImportType wraps its string in a TSLiteralType in some parser versions.
      const literal =
        sourceNode.type === 'TSLiteralType' ? sourceNode.literal : sourceNode;
      if (literal.type !== 'Literal' || typeof literal.value !== 'string') {
        context.report({ node: sourceNode, messageId: 'dynamic' });
        return;
      }
      const specifier = literal.value;
      if (!isRelative(specifier)) {
        context.report({ node: sourceNode, messageId: 'external', data: { specifier } });
        return;
      }
      if (!isInsidePolicy(path.resolve(fileDir, specifier))) {
        context.report({ node: sourceNode, messageId: 'outside', data: { specifier } });
      }
    }

    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source ?? node.argument),
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression(node) {
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          node.arguments.length > 0
        ) {
          check(node.arguments[0]);
        }
      },
    };
  },
};

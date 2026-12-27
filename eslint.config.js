const firebaseRulesPkg = require('@firebase/eslint-plugin-security-rules');
const firebaseRulesPlugin = firebaseRulesPkg.default || firebaseRulesPkg;

module.exports = [
  {
    ignores: ['dist/**/*', 'node_modules/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];

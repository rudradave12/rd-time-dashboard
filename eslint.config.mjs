import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'client/dist/**/*',
      'shared/dist/**/*',
      'server/dist/**/*',
      'database/dist/**/*',
      'node_modules/**/*',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];

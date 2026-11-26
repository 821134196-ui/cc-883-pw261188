'use strict';

/* 把 CommonJS 纯逻辑核心 + 内置场景打包成浏览器可直接 <script> 引入的全局 window.AppBundle。 */

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(root, 'src', 'core.js'), 'utf8');
const scenariosSrc = fs.readFileSync(path.join(root, 'src', 'scenarios.js'), 'utf8');

function indent(src, spaces) {
  const pad = ' '.repeat(spaces);
  return src
    .split('\n')
    .map((line) => (line.length ? pad + line : line))
    .join('\n');
}

const bundle = `/* 自动生成，请勿手改。来源：src/core.js + src/scenarios.js。重新生成：npm run build */
(function () {
  var __coreModule = { exports: {} };
  (function (module, exports) {
${indent(coreSrc, 4)}
  })(__coreModule, __coreModule.exports);
  var core = __coreModule.exports;

  var __scModule = { exports: {} };
  (function (module, exports) {
${indent(scenariosSrc, 4)}
  })(__scModule, __scModule.exports);
  var scenarios = __scModule.exports.scenarios;

  var api = { core: core, scenarios: scenarios };
  var root = typeof window !== 'undefined' ? window : globalThis;
  root.AppBundle = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
`;

const outDir = path.join(root, 'public', 'vendor');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'app-bundle.js'), bundle, 'utf8');
console.log('[build] public/vendor/app-bundle.js', Math.round(Buffer.byteLength(bundle) / 1024) + 'KB');

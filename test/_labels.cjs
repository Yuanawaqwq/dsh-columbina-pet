// 在独立上下文里读渲染器实际合并的表。每种语言分别检查，避免两个字典互相掩盖漏译。
const { runInNewContext } = require('node:vm');

function labels(src, start, end, expression) {
  const i = src.indexOf(start);
  const j = src.indexOf(end, i);
  if (i < 0 || j <= i) throw new Error('找不到翻译表 ' + start);
  return runInNewContext(src.slice(i, j) + '\n' + expression);
}
exports.desktopLabels = src => labels(src, '//#region pet/labels', '  function intervalText(', 'labelsByLang');
exports.webLabels = src => labels(src, 'const WEB_MENU_I18N =', 'const WEB_VOICE_API =',
  '({ ja: webLabels.ja.table, en: webLabels.en.table, translate: webTr })');

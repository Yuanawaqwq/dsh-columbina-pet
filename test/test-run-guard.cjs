// 守住「静默 exit 0」：判定逻辑必须同时看退出码、信号、超时和完成标记。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

let pass = 0;
let fail = 0;
function check(ok, name) {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? 'ok' : 'FAIL'}  ${name}`);
}

(async function main() {
  const { judgeCompletion, DONE_MARK } = await import('./_runner.mjs');
  check(DONE_MARK === '##DSH-TEST-DONE## ', '完成标记与 _done.cjs 一致');

  const dir = path.join(__dirname, '_fixtures');
  const run = (file, timeout) =>
    spawnSync(process.execPath, [path.join(dir, file)], { encoding: 'utf8', timeout });

  const silent = judgeCompletion(run('silent-exit.cjs', 10000));
  check(silent.ok === false && /没有完成标记/.test(silent.why), '没有标记的 exit 0 被判失败（' + silent.why + '）');

  const good = judgeCompletion(run('done-ok.cjs', 10000));
  check(good.ok === true && good.info.pass === 3 && good.info.fail === 0, '有标记的 exit 0 正常通过');

  const bad = judgeCompletion(run('done-fail.cjs', 10000));
  check(bad.ok === false && /2 条失败/.test(bad.why), '标记自报失败时退出码 0 也拦下（' + bad.why + '）');

  const hang = judgeCompletion(run('hang.cjs', 700), 700);
  check(hang.ok === false && /超时/.test(hang.why), '永不结算的子进程被判超时（' + hang.why + '）');

  const runnerSrc = fs.readFileSync(path.join(__dirname, 'run.mjs'), 'utf8');
  check(/judgeCompletion/.test(runnerSrc) && /timeout: FILE_TIMEOUT_MS/.test(runnerSrc),
    'run.mjs 确实用了判定函数并给 spawn 挂了超时');
  check(/process\.exit\(failed === 0 \? 0 : 1\)/.test(runnerSrc), 'run.mjs 用判定结果决定退出码');

  const nonZeroNoMark = judgeCompletion({ status: 1, stdout: '', stderr: 'boom' });
  check(nonZeroNoMark.ok === false && /退出码 1/.test(nonZeroNoMark.why),
    '非零退出码先报退出码，不被说成提前 exit 0（' + nonZeroNoMark.why + '）');

  const attrsPath = path.join(__dirname, '..', '.gitattributes');
  if (fs.existsSync(attrsPath)) {
    const ga = fs.readFileSync(attrsPath, 'utf8');
    check(/runtime\/electron-helper\/voice\/voice\.js text eol=lf/.test(ga) &&
      /runtime\/electron-helper\/shared-core\.js text eol=lf/.test(ga),
      '.gitattributes 给运行代码固定 LF');
  } else {
    /* npm 包不带 .gitattributes：改验解包后的运行文件本身，别让包内跑出 ENOENT */
    const runtimeFiles = [
      path.join(__dirname, '..', 'runtime/electron-helper/voice/voice.js'),
      path.join(__dirname, '..', 'runtime/electron-helper/shared-core.js'),
    ];
    check(runtimeFiles.every((p) => !fs.readFileSync(p, 'utf8').includes('\r\n')),
      '包内运行文件保持 LF（无 .gitattributes 时）');
  }

  require('./_done.cjs')(pass, fail);
  console.log(`\n${pass}/${pass + fail} passed`);
  process.exit(fail === 0 ? 0 : 1);
})();

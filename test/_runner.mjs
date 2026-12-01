// run.mjs 的判定核心：抽出来给 test-run-guard.cjs 做单元验证。
// PASS 必须同时满足：没有超时/信号、退出码 0、输出里有完成标记、标记里 fail 为 0。
export const DONE_MARK = '##DSH-TEST-DONE## ';
export const FILE_TIMEOUT_MS = 180000;

export function judgeCompletion(r, timeoutMs = FILE_TIMEOUT_MS) {
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error && r.error.code === 'ETIMEDOUT') {
    return { ok: false, why: `超时（>${timeoutMs}ms 被强制终止）`, out };
  }
  if (r.error) return { ok: false, why: `启动/运行出错：${r.error.message}`, out };
  if (r.signal) return { ok: false, why: `被信号 ${r.signal} 终止`, out };
  if (r.status !== 0) {
    return { ok: false, why: `退出码 ${r.status}`, out, status: r.status };
  }

  let mark = null;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith(DONE_MARK)) mark = line.slice(DONE_MARK.length);
  }
  if (mark === null) {
    return { ok: false, why: '没有完成标记（子进程提前 exit 0）', out, status: r.status };
  }
  let info = null;
  try {
    info = JSON.parse(mark);
  } catch {
    return { ok: false, why: '完成标记不是合法 JSON', out, status: r.status };
  }
  if (!info || typeof info.pass !== 'number' || typeof info.fail !== 'number') {
    return { ok: false, why: '完成标记缺 pass/fail 数字', out, status: r.status };
  }
  if (info.fail > 0) {
    return { ok: false, why: `完成标记报告 ${info.fail} 条失败`, out, info, status: r.status };
  }
  return { ok: true, info, out, status: r.status };
}

// 单段 Range 的解释由 HTTP 和桌面桥接共用。无法识别时按整文件读取。
function parseRangeHeader(header, size) {
  if (typeof header !== 'string') return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  let start;
  let end;
  if (!match[1]) {
    const length = Number(match[2]);
    if (!Number.isFinite(length) || length <= 0) return undefined;
    start = Math.max(0, size - length);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  if (start >= size || end < start) return { invalid: true };
  return { start, end: Math.min(end, size - 1) };
}

module.exports = { parseRangeHeader };

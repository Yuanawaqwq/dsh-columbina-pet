'use strict';
/* 真实定时器兜底：被测代码里如果一个 Promise 永远不结算，测试进程不会抛错，
   而是排空事件循环后静默 exit 0。武装一个保持引用（不 unref）的定时器，
   到点直接打印带用例名的 FAIL 并 exit 1——宁可慢一点失败，也不要假绿。 */
var timer = null;
var label = '';

function arm(ms, text) {
  disarm();
  label = text || '测试用例';
  timer = setTimeout(function () {
    timer = null;
    console.error('FAIL 超时未结算：' + label + '（' + ms + 'ms）');
    process.exit(1);
  }, ms);
}

function disarm() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

module.exports = { arm: arm, disarm: disarm };

'use strict';
/* 测试完成标记：父进程（run.mjs）必须同时看到「退出码 0」和这一行，才判 PASS。
   只加 spawn 超时不够——子进程里某个 Promise 一直不结算时，事件循环排空后
   Node 会静默 exit 0，退出码看起来完全正常，但一条断言都没跑完。 */
module.exports = function done(pass, fail) {
  var p = Number(pass) || 0;
  var f = Number(fail) || 0;
  console.log('##DSH-TEST-DONE## ' + JSON.stringify({ pass: p, fail: f }));
};
